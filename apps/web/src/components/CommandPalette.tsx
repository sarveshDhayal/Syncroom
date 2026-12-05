'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Activity,
  FileText,
  Hash,
  Kanban,
  Lock,
  MessageCircle,
  Search,
  Settings,
  Users,
} from 'lucide-react';
import { useAuthStore } from '@/stores/authStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';

export interface PaletteChannel {
  id: string;
  name: string;
  type: 'PUBLIC' | 'PRIVATE' | 'DM';
  members?: Array<{ id: string; name: string }>;
}

export interface PaletteDocument {
  id: string;
  title: string;
}

interface CommandPaletteProps {
  workspaceId: string;
  channels: PaletteChannel[];
  documents?: PaletteDocument[];
}

export function CommandPalette({
  workspaceId,
  channels,
  documents = [],
}: CommandPaletteProps) {
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const open = useWorkspaceStore((s) => s.commandPaletteOpen);
  const setOpen = useWorkspaceStore((s) => s.setCommandPaletteOpen);
  const [query, setQuery] = useState('');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen(!open);
      } else if (e.key === 'Escape' && open) {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, setOpen]);

  const items = useMemo(() => {
    const list: Array<{
      id: string;
      label: string;
      sublabel: string;
      href: string;
      icon: React.ComponentType<{ className?: string }>;
    }> = [];

    for (const ch of channels) {
      const otherMember =
        ch.type === 'DM' ? ch.members?.find((m) => m.id !== user?.id) : undefined;
      list.push({
        id: `ch-${ch.id}`,
        label: ch.type === 'DM' ? otherMember?.name || 'Direct Message' : `#${ch.name}`,
        sublabel: ch.type === 'DM' ? 'Direct Message' : `${ch.type} channel`,
        href: `/app/${workspaceId}/channels/${ch.id}`,
        icon: ch.type === 'DM' ? MessageCircle : ch.type === 'PRIVATE' ? Lock : Hash,
      });
    }

    for (const doc of documents) {
      list.push({
        id: `doc-${doc.id}`,
        label: doc.title,
        sublabel: 'Collaborative Note',
        href: `/app/${workspaceId}/notes/${doc.id}`,
        icon: FileText,
      });
    }

    list.push(
      {
        id: 'nav-notes',
        label: 'All Collaborative Notes',
        sublabel: 'Documents',
        href: `/app/${workspaceId}/notes`,
        icon: FileText,
      },
      {
        id: 'nav-kanban',
        label: 'Kanban Board',
        sublabel: 'Tasks & Sprints',
        href: `/app/${workspaceId}/tasks`,
        icon: Kanban,
      },
      {
        id: 'nav-members',
        label: 'Members & Audit Log',
        sublabel: 'Workspace Admin',
        href: `/app/${workspaceId}/members`,
        icon: Users,
      },
      {
        id: 'nav-settings',
        label: 'Profile & Active Sessions',
        sublabel: 'Account',
        href: '/settings',
        icon: Settings,
      },
    );

    if (user?.isSystemAdmin) {
      list.push({
        id: 'nav-ops',
        label: 'Operations Dashboard',
        sublabel: 'Live Telemetry & Metrics',
        href: '/ops',
        icon: Activity,
      });
    }

    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (i) => i.label.toLowerCase().includes(q) || i.sublabel.toLowerCase().includes(q),
    );
  }, [channels, documents, query, user, workspaceId]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-start justify-center pt-24 px-4"
      onClick={() => setOpen(false)}
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
    >
      <div
        className="max-w-lg w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-[var(--border-subtle)]">
          <Search className="w-4 h-4 text-[var(--text-muted)]" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to channel, DM, note, or page..."
            className="w-full bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          <kbd className="text-[10px] px-1.5 py-0.5 rounded border border-[var(--border-subtle)] text-[var(--text-muted)]">
            ESC
          </kbd>
        </div>
        <div className="max-h-80 overflow-y-auto p-2 space-y-0.5">
          {items.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--text-muted)]">
              No matching channels, documents, or commands
            </div>
          ) : (
            items.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setOpen(false);
                  setQuery('');
                  router.push(item.href);
                }}
                className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-left hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-2.5">
                  <item.icon className="w-4 h-4 text-[var(--text-secondary)]" />
                  <span className="text-sm font-medium text-[var(--text-primary)]">
                    {item.label}
                  </span>
                </div>
                <span className="text-[11px] text-[var(--text-muted)]">{item.sublabel}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
