'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { SyncroomLogo } from '@/components/SyncroomLogo';
import { ThemeToggle } from '@/components/ThemeToggle';
import { Button, Input } from '@/components/ui/Primitives';
import { ApiError, apiFetch } from '@/lib/api';
import { useAuthStore, type AuthUser } from '@/stores/authStore';

export default function RegisterPage() {
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const setSession = useAuthStore((s) => s.setSession);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (user) {
      router.replace('/app');
    }
  }, [user, router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const data = await apiFetch<{ user: AuthUser; accessToken: string }>('/api/auth/register', {
        method: 'POST',
        skipAuth: true,
        body: JSON.stringify({ name, email, password }),
      });
      setSession(data.user, data.accessToken);
      router.replace('/app');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Registration failed');
    } finally {
      setLoading(false);
    }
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
          <h1 className="text-xl font-semibold">Create your Syncroom account</h1>
          <p className="text-sm text-[var(--text-secondary)] mt-1">
            Start collaborating with your engineering team in seconds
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
            <label htmlFor="name" className="text-xs font-medium text-[var(--text-secondary)]">
              Full name
            </label>
            <Input
              id="name"
              required
              minLength={2}
              placeholder="Alice Chen"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="email" className="text-xs font-medium text-[var(--text-secondary)]">
              Work email
            </label>
            <Input
              id="email"
              type="email"
              required
              autoComplete="email"
              placeholder="alice@company.dev"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="password" className="text-xs font-medium text-[var(--text-secondary)]">
              Password (min 8 characters)
            </label>
            <Input
              id="password"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <Button type="submit" className="w-full" size="lg" disabled={loading}>
            {loading ? 'Creating account...' : 'Create account'}
          </Button>
        </form>

        <p className="text-xs text-center text-[var(--text-secondary)]">
          Already have an account?{' '}
          <Link href="/login" className="text-[var(--accent-hover)] hover:underline font-medium">
            Sign in
          </Link>
        </p>
      </div>

      <div className="text-center text-xs text-[var(--text-muted)]">Syncroom</div>
    </div>
  );
}
