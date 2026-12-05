'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { SyncroomLogo } from '@/components/SyncroomLogo';
import { ThemeToggle } from '@/components/ThemeToggle';
import { Button, Input } from '@/components/ui/Primitives';
import { ApiError, apiFetch } from '@/lib/api';
import { useAuthStore, type AuthUser } from '@/stores/authStore';

export default function LoginPage() {
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const setSession = useAuthStore((s) => s.setSession);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (user) {
      router.replace('/app');
    }
  }, [user, router]);

  const submitLogin = async (loginEmail: string, loginPassword: string) => {
    setError(null);
    setLoading(true);
    try {
      const data = await apiFetch<{ user: AuthUser; accessToken: string }>('/api/auth/login', {
        method: 'POST',
        skipAuth: true,
        body: JSON.stringify({ email: loginEmail, password: loginPassword }),
      });
      setSession(data.user, data.accessToken);
      router.replace('/app');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to sign in');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitLogin(email, password);
  };

  return (
    <div className="min-h-screen bg-[var(--bg-app)] flex flex-col justify-between p-6">
      <div className="flex items-center justify-between max-w-5xl w-full mx-auto">
        <Link href="/">
          <SyncroomLogo />
        </Link>
        <ThemeToggle />
      </div>

      <div className="max-w-md w-full mx-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 space-y-6 shadow-xl">
        <div>
          <h1 className="text-xl font-semibold">Sign in to Syncroom</h1>
          <p className="text-sm text-[var(--text-secondary)] mt-1">
            Real-time collaboration platform for engineering teams
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-[var(--danger)]/40 bg-red-500/10 px-3 py-2 text-xs text-red-400"
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="email" className="text-xs font-medium text-[var(--text-secondary)]">
              Work email
            </label>
            <Input
              id="email"
              type="email"
              required
              autoComplete="email"
              placeholder="sarvesh@syncroom.dev"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="password" className="text-xs font-medium text-[var(--text-secondary)]">
              Password
            </label>
            <Input
              id="password"
              type="password"
              required
              autoComplete="current-password"
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <Button type="submit" className="w-full" size="lg" disabled={loading}>
            {loading ? 'Signing in...' : 'Sign in'}
          </Button>
        </form>

        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-4 space-y-2.5">
          <div className="text-xs font-semibold text-[var(--text-primary)]">
            Demo Workspace Credentials
          </div>
          <div className="text-xs text-[var(--text-secondary)] space-y-1 font-mono">
            <div>Admin: sarvesh@syncroom.dev / SyncroomDemo123!</div>
            <div>Member: ananya@syncroom.dev / SyncroomDemo123!</div>
          </div>
          <div className="flex gap-2 pt-1">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="flex-1"
              onClick={() => void submitLogin('sarvesh@syncroom.dev', 'SyncroomDemo123!')}
              disabled={loading}
            >
              Demo Admin
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="flex-1"
              onClick={() => void submitLogin('ananya@syncroom.dev', 'SyncroomDemo123!')}
              disabled={loading}
            >
              Demo Member
            </Button>
          </div>
        </div>

        <p className="text-xs text-center text-[var(--text-secondary)]">
          New to Syncroom?{' '}
          <Link href="/register" className="text-[var(--accent-hover)] hover:underline font-medium">
            Create an account
          </Link>
        </p>
      </div>

      <div className="text-center text-xs text-[var(--text-muted)]">Syncroom</div>
    </div>
  );
}
