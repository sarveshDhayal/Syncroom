'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { SyncroomLogo } from '@/components/SyncroomLogo';
import { Button, Skeleton } from '@/components/ui/Primitives';
import { ApiError, apiFetch } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';

interface InvitePreview {
  id: string;
  role: string;
  expiresAt: string;
  valid: boolean;
  workspace: { id: string; name: string; slug: string };
  invitedBy: { id: string; name: string };
}

export default function InvitePage() {
  const params = useParams<{ token: string }>();
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const hydrated = useAuthStore((s) => s.hydrated);

  const [invite, setInvite] = useState<InvitePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!hydrated) return;
    if (!user) {
      setLoading(false);
      return;
    }
    apiFetch<{ invite: InvitePreview }>(`/api/workspaces/invites/${params.token}`)
      .then((res) => setInvite(res.invite))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Invalid invite'))
      .finally(() => setLoading(false));
  }, [hydrated, user, params.token]);

  const handleAccept = async () => {
    setSubmitting(true);
    try {
      const res = await apiFetch<{ workspace: { id: string } }>(
        `/api/workspaces/invites/${params.token}/accept`,
        { method: 'POST' },
      );
      router.replace(`/app/${res.workspace.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to accept invite');
      setSubmitting(false);
    }
  };

  const handleReject = async () => {
    setSubmitting(true);
    try {
      await apiFetch(`/api/workspaces/invites/${params.token}/reject`, { method: 'POST' });
      router.replace('/app');
    } catch {
      router.replace('/app');
    }
  };

  return (
    <div className="min-h-screen bg-[var(--bg-app)] flex items-center justify-center p-6">
      <div className="max-w-md w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 space-y-6">
        <SyncroomLogo />

        {!hydrated || loading ? (
          <div className="space-y-3">
            <Skeleton className="h-6 w-2/3" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : !user ? (
          <div className="space-y-4">
            <h1 className="text-lg font-semibold">Sign in to accept workspace invitation</h1>
            <p className="text-sm text-[var(--text-secondary)]">
              Please sign in or register first, then return to this invite link.
            </p>
            <div className="flex gap-2">
              <Link href="/login" className="flex-1">
                <Button className="w-full">Sign in</Button>
              </Link>
              <Link href="/register" className="flex-1">
                <Button variant="secondary" className="w-full">
                  Register
                </Button>
              </Link>
            </div>
          </div>
        ) : error ? (
          <div className="space-y-4">
            <h1 className="text-lg font-semibold text-red-400">Invitation Unavailable</h1>
            <p className="text-sm text-[var(--text-secondary)]">{error}</p>
            <Link href="/app">
              <Button variant="secondary">Back to Syncroom</Button>
            </Link>
          </div>
        ) : invite ? (
          <div className="space-y-4">
            <h1 className="text-lg font-semibold">
              Join <span className="text-[var(--accent-hover)]">{invite.workspace.name}</span>
            </h1>
            <p className="text-sm text-[var(--text-secondary)]">
              {invite.invitedBy.name} invited you to join as <strong>{invite.role}</strong>.
            </p>
            {!invite.valid ? (
              <p className="text-xs text-red-400">This invitation has expired or was revoked.</p>
            ) : (
              <div className="flex gap-3 pt-2">
                <Button onClick={handleAccept} disabled={submitting} className="flex-1">
                  Accept &amp; Join
                </Button>
                <Button
                  variant="secondary"
                  onClick={handleReject}
                  disabled={submitting}
                  className="flex-1"
                >
                  Decline
                </Button>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
