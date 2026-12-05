'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCursor from '@tiptap/extension-collaboration-cursor';
import Placeholder from '@tiptap/extension-placeholder';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import {
  Bold,
  Code,
  Heading1,
  Heading2,
  History,
  Italic,
  List,
  ListOrdered,
  RotateCcw,
  Save,
} from 'lucide-react';
import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';
import { PRESENCE_COLORS } from '@syncroom/shared';
import { WorkspaceShell } from '@/components/WorkspaceShell';
import { Badge, Button, Input } from '@/components/ui/Primitives';
import { ApiError, apiFetch, WS_BASE_URL } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';

interface DocumentDetails {
  id: string;
  title: string;
  versions: Array<{
    id: string;
    label: string;
    createdAt: string;
    createdBy: { id: string; name: string };
  }>;
}

function getUserColor(userId: string): string {
  let hash = 0;
  for (let i = 0; i < userId.length; i++) {
    hash = (hash * 31 + userId.charCodeAt(i)) >>> 0;
  }
  return PRESENCE_COLORS[hash % PRESENCE_COLORS.length]!;
}

function CollaborativeTiptap({
  documentId,
  user,
  token,
}: {
  documentId: string;
  user: { id: string; name: string };
  token: string;
}) {
  const [synced, setSynced] = useState(false);
  const [peers, setPeers] = useState<Array<{ name: string; color: string }>>([]);

  const { ydoc, provider } = useMemo(() => {
    const doc = new Y.Doc();
    const wsHttpBase = WS_BASE_URL.replace(/^http/, 'ws');
    const prov = new WebsocketProvider(`${wsHttpBase}/yjs`, documentId, doc, {
      params: { token },
    });
    return { ydoc: doc, provider: prov };
  }, [documentId, token]);

  useEffect(() => {
    if (provider.synced) {
      setSynced(true);
    }
    const onSync = (isSynced: boolean) => setSynced(isSynced);
    provider.on('sync', onSync);

    const updatePeers = () => {
      const states = Array.from(provider.awareness.getStates().values()) as Array<{
        user?: { name: string; color: string };
      }>;
      const list = states.filter((s) => s.user).map((s) => s.user!);
      setPeers(list);
    };
    provider.awareness.on('change', updatePeers);
    updatePeers();

    return () => {
      provider.off('sync', onSync);
      provider.awareness.off('change', updatePeers);
      provider.destroy();
      ydoc.destroy();
    };
  }, [provider, ydoc]);

  const editor = useEditor(
    {
      immediatelyRender: false,
      extensions: [
        StarterKit.configure({
          history: false,
        }),
        Placeholder.configure({
          placeholder: 'Start collaborating in real time — concurrent edits merge via Yjs CRDT...',
        }),
        Collaboration.configure({
          document: ydoc,
        }),
        CollaborationCursor.configure({
          provider,
          user: {
            name: user.name,
            color: getUserColor(user.id),
          },
        }),
      ],
    },
    [provider, ydoc, user.id, user.name],
  );

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="px-4 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}
            className="p-1.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
            title="Heading 1"
          >
            <Heading1 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
            className="p-1.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
            title="Heading 2"
          >
            <Heading2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => editor?.chain().focus().toggleBold().run()}
            className="p-1.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
            title="Bold"
          >
            <Bold className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => editor?.chain().focus().toggleItalic().run()}
            className="p-1.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
            title="Italic"
          >
            <Italic className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => editor?.chain().focus().toggleBulletList().run()}
            className="p-1.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
            title="Bullet List"
          >
            <List className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => editor?.chain().focus().toggleOrderedList().run()}
            className="p-1.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
            title="Numbered List"
          >
            <ListOrdered className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => editor?.chain().focus().toggleCodeBlock().run()}
            className="p-1.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
            title="Code Block"
          >
            <Code className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1">
            {peers.map((p, idx) => (
              <span
                key={`${p.name}-${idx}`}
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium text-white"
                style={{ backgroundColor: p.color }}
              >
                {p.name}
              </span>
            ))}
          </div>
          <Badge variant={synced ? 'success' : 'warning'}>
            {synced ? 'CRDT Synced' : 'Syncing...'}
          </Badge>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-3xl mx-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 tiptap-editor-content">
          <EditorContent editor={editor} />
        </div>
      </div>
    </div>
  );
}

export default function NoteEditorPage() {
  const { workspaceId, documentId } = useParams<{
    workspaceId: string;
    documentId: string;
  }>();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const accessToken = useAuthStore((s) => s.accessToken);
  const addToast = useWorkspaceStore((s) => s.addToast);

  const [snapshotLabel, setSnapshotLabel] = useState('');
  const [savingSnap, setSavingSnap] = useState(false);

  const { data } = useQuery({
    queryKey: ['document', documentId],
    queryFn: () => apiFetch<{ document: DocumentDetails }>(`/api/documents/${documentId}`),
    enabled: Boolean(user),
  });

  const handleSaveSnapshot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!snapshotLabel.trim()) return;
    setSavingSnap(true);
    try {
      await apiFetch(`/api/documents/${documentId}/versions`, {
        method: 'POST',
        body: JSON.stringify({ label: snapshotLabel.trim() }),
      });
      setSnapshotLabel('');
      await queryClient.invalidateQueries({ queryKey: ['document', documentId] });
      addToast({ title: 'Version snapshot saved', variant: 'success' });
    } catch (err) {
      addToast({
        title: 'Snapshot failed',
        description: err instanceof ApiError ? err.message : 'Error',
        variant: 'error',
      });
    } finally {
      setSavingSnap(false);
    }
  };

  const handleRestore = async (versionId: string, label: string) => {
    try {
      await apiFetch(`/api/documents/${documentId}/versions/${versionId}/restore`, {
        method: 'POST',
      });
      addToast({ title: `Restored "${label}"`, variant: 'success' });
    } catch (err) {
      addToast({
        title: 'Restore failed',
        description: err instanceof ApiError ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  return (
    <WorkspaceShell workspaceId={workspaceId} title={data?.document.title || 'Collaborative Note'}>
      <div className="flex-1 flex min-h-0 flex-col xl:flex-row">
        {user && accessToken ? (
          <CollaborativeTiptap
            documentId={documentId}
            user={{ id: user.id, name: user.name }}
            token={accessToken}
          />
        ) : null}

        <aside className="w-full xl:w-72 shrink-0 border-t xl:border-t-0 xl:border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-4 overflow-y-auto">
          <div className="flex items-center gap-2 text-xs font-semibold">
            <History className="w-4 h-4 text-[var(--accent-hover)]" />
            <span>Version Snapshots</span>
          </div>

          <form onSubmit={handleSaveSnapshot} className="space-y-2">
            <Input
              required
              placeholder="Snapshot label (e.g. v1.0 RFC)"
              value={snapshotLabel}
              onChange={(e) => setSnapshotLabel(e.target.value)}
              className="h-8 text-xs"
            />
            <Button type="submit" size="sm" className="w-full" disabled={savingSnap}>
              <Save className="w-3.5 h-3.5" />
              Save Snapshot
            </Button>
          </form>

          <div className="space-y-2">
            {(data?.document.versions ?? []).map((v) => (
              <div
                key={v.id}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2.5 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium truncate">{v.label}</span>
                  <button
                    type="button"
                    onClick={() => void handleRestore(v.id, v.label)}
                    className="inline-flex items-center gap-1 text-[11px] text-[var(--accent-hover)] hover:underline cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Restore
                  </button>
                </div>
                <div className="text-[10px] text-[var(--text-muted)]">
                  {v.createdBy.name} • {new Date(v.createdAt).toLocaleString()}
                </div>
              </div>
            ))}
          </div>
        </aside>
      </div>
    </WorkspaceShell>
  );
}
