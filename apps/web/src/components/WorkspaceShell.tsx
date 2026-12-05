'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  ChevronDown,
  FileText,
  Hash,
  Kanban,
  Lock,
  LogOut,
  Menu,
  MessageCircle,
  PanelRight,
  Plus,
  Search,
  Settings,
  Users,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type { PresenceEntry } from '@syncroom/shared';
import { CommandPalette } from '@/components/CommandPalette';
import { SyncroomLogo } from '@/components/SyncroomLogo';
import { ThemeToggle } from '@/components/ThemeToggle';
import { Badge, Button, Input } from '@/components/ui/Primitives';
import { apiFetch } from '@/lib/api';
import { disconnectSocket, ensureSocketConnected } from '@/lib/socket';
import { useAuthStore } from '@/stores/authStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';

interface WorkspaceSummary {
  id: string;
  name: string;
  slug: string;
  role: string;
}

interface ChannelSummary {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  type: 'PUBLIC' | 'PRIVATE' | 'DM';
  lastSeq: number;
  lastReadSeq: number;
  unreadCount: number;
  members?: Array<{ id: string; name: string; email: string; avatarUrl: string | null }>;
}

interface WorkspaceMemberItem {
  id: string;
  userId: string;
  role: string;
  user: { id: string; name: string; email: string; avatarUrl: string | null };
}

export function WorkspaceShell({
  workspaceId,
  title,
  children,
}: {
  workspaceId: string;
  title?: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();

  const user = useAuthStore((s) => s.user);
  const hydrated = useAuthStore((s) => s.hydrated);
  const clearSession = useAuthStore((s) => s.clearSession);

  const connectionState = useWorkspaceStore((s) => s.connectionState);
  const offlineQueueCount = useWorkspaceStore((s) => s.offlineQueue.length);
  const presenceByUser = useWorkspaceStore((s) => s.presenceByUser);
  const setPresenceBatch = useWorkspaceStore((s) => s.setPresenceBatch);
  const setCommandPaletteOpen = useWorkspaceStore((s) => s.setCommandPaletteOpen);
  const addToast = useWorkspaceStore((s) => s.addToast);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [rightPanelOpen, setRightPanelOpen] = useState(true);
  const [rightTab, setRightTab] = useState<'members' | 'search'>('members');

  const [showCreateChannel, setShowCreateChannel] = useState(false);
  const [newChannelName, setNewChannelName] = useState('');
  const [newChannelPrivate, setNewChannelPrivate] = useState(false);

  const [showCreateWorkspace, setShowCreateWorkspace] = useState(false);
  const [newWorkspaceName, setNewWorkspaceName] = useState('');

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<
    Array<{
      id: string;
      channelId: string;
      channelName: string;
      authorName: string;
      content: string;
      createdAt: string;
    }>
  >([]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (hydrated && !user) {
      router.replace('/login');
    }
  }, [hydrated, user, router]);

  useEffect(() => {
    if (!user) return;
    const sock = ensureSocketConnected(() => {
      void queryClient.invalidateQueries({ queryKey: ['channels', workspaceId] });
      void queryClient.invalidateQueries({ queryKey: ['messages'] });
    });
    if (sock) {
      sock.emit('workspace:join', { workspaceId });
      const onChannelCreated = () => {
        void queryClient.invalidateQueries({ queryKey: ['channels', workspaceId] });
      };
      sock.on('channel:created', onChannelCreated);
      return () => {
        sock.off('channel:created', onChannelCreated);
      };
    }
  }, [user, workspaceId, queryClient]);

  const { data: workspacesData } = useQuery({
    queryKey: ['workspaces'],
    queryFn: () => apiFetch<{ workspaces: WorkspaceSummary[] }>('/api/workspaces'),
    enabled: Boolean(user),
  });

  const { data: channelsData } = useQuery({
    queryKey: ['channels', workspaceId],
    queryFn: () =>
      apiFetch<{ channels: ChannelSummary[] }>(`/api/workspaces/${workspaceId}/channels`),
    enabled: Boolean(user && workspaceId),
  });

  const { data: membersData } = useQuery({
    queryKey: ['members', workspaceId],
    queryFn: () =>
      apiFetch<{ members: WorkspaceMemberItem[] }>(`/api/workspaces/${workspaceId}/members`),
    enabled: Boolean(user && workspaceId),
  });

  useQuery({
    queryKey: ['presence', workspaceId],
    queryFn: async () => {
      const res = await apiFetch<{ presence: PresenceEntry[] }>(
        `/api/workspaces/${workspaceId}/presence`,
      );
      setPresenceBatch(res.presence);
      return res;
    },
    enabled: Boolean(user && workspaceId),
    refetchInterval: 30_000,
  });

  const currentWorkspace = workspacesData?.workspaces.find((w) => w.id === workspaceId);
  const channels = channelsData?.channels ?? [];
  const regularChannels = channels.filter((c) => c.type !== 'DM');
  const dmChannels = channels.filter((c) => c.type === 'DM');
  const members = membersData?.members ?? [];

  const handleCreateChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch<{ channel: { id: string } }>(
        `/api/workspaces/${workspaceId}/channels`,
        {
          method: 'POST',
          body: JSON.stringify({
            name: newChannelName.toLowerCase().replace(/\s+/g, '-'),
            type: newChannelPrivate ? 'PRIVATE' : 'PUBLIC',
          }),
        },
      );
      setNewChannelName('');
      setShowCreateChannel(false);
      await queryClient.invalidateQueries({ queryKey: ['channels', workspaceId] });
      router.push(`/app/${workspaceId}/channels/${res.channel.id}`);
    } catch (err) {
      addToast({
        title: 'Could not create channel',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch<{ workspace: { id: string } }>('/api/workspaces', {
        method: 'POST',
        body: JSON.stringify({ name: newWorkspaceName }),
      });
      setNewWorkspaceName('');
      setShowCreateWorkspace(false);
      await queryClient.invalidateQueries({ queryKey: ['workspaces'] });
      router.push(`/app/${res.workspace.id}`);
    } catch (err) {
      addToast({
        title: 'Could not create workspace',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  const handleStartDm = async (targetUserId: string) => {
    if (targetUserId === user?.id) return;
    try {
      const res = await apiFetch<{ channel: { id: string } }>(
        `/api/workspaces/${workspaceId}/dms`,
        {
          method: 'POST',
          body: JSON.stringify({ targetUserId }),
        },
      );
      await queryClient.invalidateQueries({ queryKey: ['channels', workspaceId] });
      router.push(`/app/${workspaceId}/channels/${res.channel.id}`);
    } catch (err) {
      addToast({
        title: 'Failed to open DM',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setSearching(true);
    try {
      const res = await apiFetch<{
        results: Array<{
          id: string;
          channelId: string;
          channelName: string;
          authorName: string;
          content: string;
          createdAt: string;
        }>;
      }>(
        `/api/messages/search?workspaceId=${workspaceId}&q=${encodeURIComponent(searchQuery.trim())}`,
      );
      setSearchResults(res.results);
    } finally {
      setSearching(false);
    }
  };

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    disconnectSocket();
    clearSession();
    router.replace('/login');
  };

  if (!hydrated || !user) {
    return (
      <div className="min-h-screen bg-[var(--bg-app)] flex items-center justify-center text-sm text-[var(--text-secondary)]">
        Loading Syncroom...
      </div>
    );
  }

  return (
    <div className="h-screen flex flex-col bg-[var(--bg-app)] text-[var(--text-primary)] overflow-hidden">
      <CommandPalette workspaceId={workspaceId} channels={channels} />

      {connectionState !== 'connected' && (
        <div
          role="status"
          className={`px-4 py-1.5 text-xs font-medium flex items-center justify-center gap-2 ${
            connectionState === 'reconnecting'
              ? 'bg-amber-500/15 text-amber-300 border-b border-amber-500/30'
              : 'bg-red-500/15 text-red-300 border-b border-red-500/30'
          }`}
        >
          <WifiOff className="w-3.5 h-3.5" />
          <span>
            {connectionState === 'reconnecting'
              ? 'Reconnecting to Syncroom cluster...'
              : 'Offline — unsent messages are queued locally and will flush automatically on reconnect.'}
            {offlineQueueCount > 0 ? ` (${offlineQueueCount} queued)` : ''}
          </span>
        </div>
      )}

      <div className="flex-1 flex min-h-0">
        {sidebarOpen && (
          <aside className="w-64 shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] flex flex-col">
            <div className="h-14 px-4 border-b border-[var(--border-subtle)] flex items-center justify-between">
              <Link href={`/app/${workspaceId}`}>
                <SyncroomLogo size={24} />
              </Link>
              <button
                type="button"
                onClick={() => setShowCreateWorkspace(true)}
                title="Create workspace"
                className="p-1.5 rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>

            <div className="px-3 py-2.5 border-b border-[var(--border-subtle)]">
              <div className="relative">
                <select
                  aria-label="Switch workspace"
                  value={workspaceId}
                  onChange={(e) => router.push(`/app/${e.target.value}`)}
                  className="w-full appearance-none rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 pr-8 text-xs font-semibold text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)] cursor-pointer"
                >
                  {(workspacesData?.workspaces ?? []).map((ws) => (
                    <option key={ws.id} value={ws.id}>
                      {ws.name} ({ws.role})
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)] absolute right-2.5 top-2.5 pointer-events-none" />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-2.5 py-3 space-y-5">
              <nav className="space-y-0.5" aria-label="Workspace navigation">
                <Link
                  href={`/app/${workspaceId}/notes`}
                  className={`flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                    pathname.includes('/notes')
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-hover)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <FileText className="w-3.5 h-3.5" />
                  Collaborative Notes
                </Link>
                <Link
                  href={`/app/${workspaceId}/tasks`}
                  className={`flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                    pathname.includes('/tasks')
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-hover)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Kanban className="w-3.5 h-3.5" />
                  Kanban Board
                </Link>
                <Link
                  href={`/app/${workspaceId}/members`}
                  className={`flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                    pathname.includes('/members')
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-hover)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Users className="w-3.5 h-3.5" />
                  Members &amp; Audit
                </Link>
                {user.isSystemAdmin && (
                  <Link
                    href="/ops"
                    className={`flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                      pathname.startsWith('/ops')
                        ? 'bg-[var(--accent-soft)] text-[var(--accent-hover)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Activity className="w-3.5 h-3.5" />
                    Ops Dashboard
                  </Link>
                )}
              </nav>

              <div>
                <div className="flex items-center justify-between px-2.5 mb-1.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Channels
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowCreateChannel(true)}
                    className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                    aria-label="Create channel"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="space-y-0.5">
                  {regularChannels.map((ch) => {
                    const active = pathname.includes(`/channels/${ch.id}`);
                    return (
                      <Link
                        key={ch.id}
                        href={`/app/${workspaceId}/channels/${ch.id}`}
                        className={`flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs transition-colors ${
                          active
                            ? 'bg-[var(--accent-soft)] text-[var(--accent-hover)] font-medium'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <span className="flex items-center gap-2 truncate">
                          {ch.type === 'PRIVATE' ? (
                            <Lock className="w-3.5 h-3.5 shrink-0" />
                          ) : (
                            <Hash className="w-3.5 h-3.5 shrink-0" />
                          )}
                          <span className="truncate">{ch.name}</span>
                        </span>
                        {ch.unreadCount > 0 && !active && (
                          <span className="px-1.5 py-0.2 rounded-full bg-[var(--accent)] text-white text-[10px] font-semibold">
                            {ch.unreadCount}
                          </span>
                        )}
                      </Link>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="px-2.5 mb-1.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Direct Messages
                  </span>
                </div>
                <div className="space-y-0.5">
                  {dmChannels.map((dm) => {
                    const other = dm.members?.find((m) => m.id !== user.id);
                    const active = pathname.includes(`/channels/${dm.id}`);
                    const status = other ? presenceByUser[other.id]?.status : 'offline';
                    return (
                      <Link
                        key={dm.id}
                        href={`/app/${workspaceId}/channels/${dm.id}`}
                        className={`flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs transition-colors ${
                          active
                            ? 'bg-[var(--accent-soft)] text-[var(--accent-hover)] font-medium'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <span className="flex items-center gap-2 truncate">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              status === 'online'
                                ? 'bg-emerald-400'
                                : status === 'away'
                                  ? 'bg-amber-400'
                                  : 'bg-slate-500'
                            }`}
                          />
                          <span className="truncate">{other?.name || 'Direct Message'}</span>
                        </span>
                        {dm.unreadCount > 0 && !active && (
                          <span className="px-1.5 py-0.2 rounded-full bg-[var(--accent)] text-white text-[10px] font-semibold">
                            {dm.unreadCount}
                          </span>
                        )}
                      </Link>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="p-3 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2">
              <Link
                href="/settings"
                className="flex items-center gap-2 min-w-0 hover:opacity-80 transition-opacity"
              >
                <div className="w-7 h-7 rounded-full bg-[var(--accent-soft)] text-[var(--accent-hover)] flex items-center justify-center text-xs font-semibold shrink-0">
                  {user.name.slice(0, 2).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-medium truncate">{user.name}</div>
                  <div className="text-[10px] text-[var(--text-muted)] truncate">{user.email}</div>
                </div>
              </Link>
              <div className="flex items-center gap-1 shrink-0">
                <Link
                  href="/settings"
                  aria-label="Settings"
                  className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Settings className="w-3.5 h-3.5" />
                </Link>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  aria-label="Sign out"
                  className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-red-400 hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </aside>
        )}

        <div className="flex-1 flex flex-col min-w-0">
          <header className="h-14 shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setSidebarOpen(!sidebarOpen)}
                aria-label="Toggle sidebar"
                className="p-1.5 rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Menu className="w-4 h-4" />
              </button>
              <h1 className="text-sm font-semibold truncate">
                {title || currentWorkspace?.name || 'Syncroom'}
              </h1>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setCommandPaletteOpen(true)}
                className="hidden sm:inline-flex items-center gap-2 h-8 px-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <Search className="w-3.5 h-3.5" />
                <span>Jump to...</span>
                <kbd className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                  ⌘K
                </kbd>
              </button>

              <Badge variant={connectionState === 'connected' ? 'success' : 'warning'}>
                <Wifi className="w-3 h-3" />
                <span className="hidden md:inline capitalize">{connectionState}</span>
              </Badge>

              <ThemeToggle />

              <button
                type="button"
                onClick={() => setRightPanelOpen(!rightPanelOpen)}
                aria-label="Toggle right panel"
                className="p-1.5 rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <PanelRight className="w-4 h-4" />
              </button>
            </div>
          </header>

          <div className="flex-1 flex min-h-0">
            <main className="flex-1 min-w-0 flex flex-col">{children}</main>

            {rightPanelOpen && (
              <aside className="hidden lg:flex w-72 shrink-0 border-l border-[var(--border-subtle)] bg-[var(--bg-sidebar)] flex-col">
                <div className="flex border-b border-[var(--border-subtle)]">
                  <button
                    type="button"
                    onClick={() => setRightTab('members')}
                    className={`flex-1 py-2.5 text-xs font-medium cursor-pointer border-b-2 ${
                      rightTab === 'members'
                        ? 'border-[var(--accent)] text-[var(--text-primary)]'
                        : 'border-transparent text-[var(--text-muted)]'
                    }`}
                  >
                    Members ({members.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setRightTab('search')}
                    className={`flex-1 py-2.5 text-xs font-medium cursor-pointer border-b-2 ${
                      rightTab === 'search'
                        ? 'border-[var(--accent)] text-[var(--text-primary)]'
                        : 'border-transparent text-[var(--text-muted)]'
                    }`}
                  >
                    Search
                  </button>
                </div>

                {rightTab === 'members' ? (
                  <div className="flex-1 overflow-y-auto p-3 space-y-1.5">
                    {members.map((m) => {
                      const status = presenceByUser[m.userId]?.status ?? 'offline';
                      return (
                        <div
                          key={m.id}
                          className="flex items-center justify-between px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] group"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                status === 'online'
                                  ? 'bg-emerald-400'
                                  : status === 'away'
                                    ? 'bg-amber-400'
                                    : 'bg-slate-500'
                              }`}
                              title={status}
                            />
                            <div className="min-w-0">
                              <div className="text-xs font-medium truncate">{m.user.name}</div>
                              <div className="text-[10px] text-[var(--text-muted)]">{m.role}</div>
                            </div>
                          </div>
                          {m.userId !== user.id && (
                            <button
                              type="button"
                              onClick={() => void handleStartDm(m.userId)}
                              title={`Message ${m.user.name}`}
                              className="opacity-0 group-hover:opacity-100 p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                            >
                              <MessageCircle className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="flex-1 flex flex-col p-3 gap-3 overflow-y-auto">
                    <form onSubmit={handleSearch} className="flex gap-1.5">
                      <Input
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search messages..."
                        className="h-8 text-xs"
                      />
                      <Button type="submit" size="sm" disabled={searching}>
                        Go
                      </Button>
                    </form>
                    <div className="space-y-2">
                      {searchResults.map((r) => (
                        <Link
                          key={r.id}
                          href={`/app/${workspaceId}/channels/${r.channelId}`}
                          className="block rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 hover:border-[var(--border-strong)]"
                        >
                          <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                            <span>#{r.channelName}</span>
                            <span>{r.authorName}</span>
                          </div>
                          <p className="text-xs text-[var(--text-primary)] mt-1 line-clamp-2">
                            {r.content}
                          </p>
                        </Link>
                      ))}
                    </div>
                  </div>
                )}
              </aside>
            )}
          </div>
        </div>
      </div>

      {showCreateChannel && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateChannel}
            className="max-w-sm w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">Create Channel</h2>
              <button
                type="button"
                onClick={() => setShowCreateChannel(false)}
                className="text-[var(--text-muted)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <Input
              required
              placeholder="e.g. incident-response"
              value={newChannelName}
              onChange={(e) => setNewChannelName(e.target.value)}
            />
            <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
              <input
                type="checkbox"
                checked={newChannelPrivate}
                onChange={(e) => setNewChannelPrivate(e.target.checked)}
              />
              Private channel (invite-only)
            </label>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setShowCreateChannel(false)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm">
                Create
              </Button>
            </div>
          </form>
        </div>
      )}

      {showCreateWorkspace && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateWorkspace}
            className="max-w-sm w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">Create Workspace</h2>
              <button
                type="button"
                onClick={() => setShowCreateWorkspace(false)}
                className="text-[var(--text-muted)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <Input
              required
              placeholder="e.g. Syncroom Platform"
              value={newWorkspaceName}
              onChange={(e) => setNewWorkspaceName(e.target.value)}
            />
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setShowCreateWorkspace(false)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm">
                Create
              </Button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
