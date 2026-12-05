'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Shield, Trash2 } from 'lucide-react';
import { SyncroomLogo } from '@/components/SyncroomLogo';
import { ThemeToggle } from '@/components/ThemeToggle';
import { Badge, Button, Input } from '@/components/ui/Primitives';
import { ApiError, apiFetch } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';

export default function SettingsPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const hydrated = useAuthStore((s) => s.hydrated);
  const setUser = useAuthStore((s) => s.setUser);
  const addToast = useWorkspaceStore((s) => s.addToast);

  const [name, setName] = useState(user?.name || '');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');

  useEffect(() => {
    if (hydrated && !user) router.replace('/login');
    if (user) setName(user.name);
  }, [hydrated, user, router]);

  const { data: sessionsData } = useQuery({
    queryKey: ['sessions'],
    queryFn: () =>
      apiFetch<{
        sessions: Array<{
          id: string;
          userAgent: string | null;
          ipAddress: string | null;
          revokedAt: string | null;
          lastActiveAt: string;
          current: boolean;
        }>;
      }>('/api/auth/sessions'),
    enabled: Boolean(user),
  });

  const handleUpdateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch<{ user: typeof user }>('/api/auth/me', {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      });
      if (res.user) setUser(res.user);
      addToast({ title: 'Profile updated', variant: 'success' });
    } catch (err) {
      addToast({
        title: 'Update failed',
        description: err instanceof ApiError ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setCurrentPassword('');
      setNewPassword('');
      await queryClient.invalidateQueries({ queryKey: ['sessions'] });
      addToast({
        title: 'Password updated',
        description: 'All other active sessions were revoked.',
        variant: 'success',
      });
    } catch (err) {
      addToast({
        title: 'Password change failed',
        description: err instanceof ApiError ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    await apiFetch(`/api/auth/sessions/${sessionId}`, { method: 'DELETE' });
    await queryClient.invalidateQueries({ queryKey: ['sessions'] });
    addToast({ title: 'Session revoked', variant: 'success' });
  };

  if (!hydrated || !user) return null;

  return (
    <div className="min-h-screen bg-[var(--bg-app)] p-6">
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-4">
            <Link href="/app">
              <Button variant="secondary" size="sm">
                <ArrowLeft className="w-3.5 h-3.5" />
                Back
              </Button>
            </Link>
            <SyncroomLogo size={24} />
          </div>
          <ThemeToggle />
        </div>

        <form
          onSubmit={handleUpdateProfile}
          className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 space-y-4"
        >
          <h1 className="text-base font-semibold">Profile Settings</h1>
          <div className="grid sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs text-[var(--text-secondary)]">Display Name</label>
              <Input value={name} onChange={(e) => setName(e.target.value)} required />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs text-[var(--text-secondary)]">Email</label>
              <Input value={user.email} disabled />
            </div>
          </div>
          <Button type="submit" size="sm">
            Save Profile
          </Button>
        </form>

        <form
          onSubmit={handleChangePassword}
          className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 space-y-4"
        >
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-[var(--accent-hover)]" />
            <h2 className="text-base font-semibold">Security &amp; Password</h2>
          </div>
          <div className="grid sm:grid-cols-2 gap-4">
            <Input
              type="password"
              required
              placeholder="Current password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
            />
            <Input
              type="password"
              required
              minLength={8}
              placeholder="New password (min 8 chars)"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
          </div>
          <Button type="submit" size="sm">
            Update Password
          </Button>
        </form>

        <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
          <div className="px-6 py-4 border-b border-[var(--border-subtle)] font-semibold text-sm">
            Active &amp; Recent Sessions
          </div>
          <div className="divide-y divide-[var(--border-subtle)]">
            {(sessionsData?.sessions ?? []).map((s) => (
              <div key={s.id} className="px-6 py-3 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs font-medium">
                    <span className="truncate">{s.userAgent || 'Syncroom Client'}</span>
                    {s.current && <Badge variant="success">Current</Badge>}
                    {s.revokedAt && <Badge variant="danger">Revoked</Badge>}
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                    IP: {s.ipAddress || 'unknown'} • Last active:{' '}
                    {new Date(s.lastActiveAt).toLocaleString()}
                  </div>
                </div>
                {!s.revokedAt && !s.current && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleRevokeSession(s.id)}
                  >
                    <Trash2 className="w-3.5 h-3.5 text-red-400" />
                    Revoke
                  </Button>
                )}
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
