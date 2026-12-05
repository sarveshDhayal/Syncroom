'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, Plus, Trash2 } from 'lucide-react';
import { WorkspaceShell } from '@/components/WorkspaceShell';
import { Button, Input, Skeleton } from '@/components/ui/Primitives';
import { ApiError, apiFetch } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspaceStore';

interface DocumentSummary {
  id: string;
  title: string;
  channel: { id: string; name: string } | null;
  createdBy: { id: string; name: string };
  versionCount: number;
  updatedAt: string;
}

export default function NotesListPage() {
  const { workspaceId } = useParams<{ workspaceId: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const addToast = useWorkspaceStore((s) => s.addToast);

  const [title, setTitle] = useState('');
  const [creating, setCreating] = useState(false);

  const { data, isLoading } = useQuery({
    queryKey: ['documents', workspaceId],
    queryFn: () =>
      apiFetch<{ documents: DocumentSummary[] }>(
        `/api/workspaces/${workspaceId}/documents`,
      ),
  });

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setCreating(true);
    try {
      const res = await apiFetch<{ document: { id: string } }>(
        `/api/workspaces/${workspaceId}/documents`,
        {
          method: 'POST',
          body: JSON.stringify({ title: title.trim() }),
        },
      );
      setTitle('');
      await queryClient.invalidateQueries({ queryKey: ['documents', workspaceId] });
      router.push(`/app/${workspaceId}/notes/${res.document.id}`);
    } catch (err) {
      addToast({
        title: 'Failed to create note',
        description: err instanceof ApiError ? err.message : 'Error',
        variant: 'error',
      });
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (docId: string) => {
    try {
      await apiFetch(`/api/documents/${docId}`, { method: 'DELETE' });
      await queryClient.invalidateQueries({ queryKey: ['documents', workspaceId] });
      addToast({ title: 'Note deleted', variant: 'success' });
    } catch (err) {
      addToast({
        title: 'Delete failed',
        description: err instanceof ApiError ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  return (
    <WorkspaceShell workspaceId={workspaceId} title="Collaborative Notes">
      <div className="p-6 max-w-4xl space-y-6 overflow-y-auto">
        <form
          onSubmit={handleCreate}
          className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 flex flex-wrap gap-3 items-center"
        >
          <Input
            required
            placeholder="New engineering spec or runbook title..."
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="flex-1 min-w-56"
          />
          <Button type="submit" disabled={creating || !title.trim()}>
            <Plus className="w-4 h-4" />
            New Note
          </Button>
        </form>

        {isLoading ? (
          <div className="space-y-3">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : (data?.documents.length ?? 0) === 0 ? (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-10 text-center space-y-2">
            <FileText className="w-8 h-8 text-[var(--text-muted)] mx-auto" />
            <div className="text-sm font-medium">No collaborative notes yet</div>
            <p className="text-xs text-[var(--text-muted)]">
              Create a note above to edit in real time with Yjs CRDT conflict resolution.
            </p>
          </div>
        ) : (
          <div className="grid sm:grid-cols-2 gap-4">
            {data?.documents.map((doc) => (
              <div
                key={doc.id}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 flex items-start justify-between gap-3 hover:border-[var(--border-strong)] transition-colors"
              >
                <Link href={`/app/${workspaceId}/notes/${doc.id}`} className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <FileText className="w-4 h-4 text-[var(--accent-hover)] shrink-0" />
                    <span className="text-sm font-semibold truncate">{doc.title}</span>
                  </div>
                  <div className="text-xs text-[var(--text-muted)] mt-1.5">
                    By {doc.createdBy.name} • {doc.versionCount} snapshots • Updated{' '}
                    {new Date(doc.updatedAt).toLocaleDateString()}
                  </div>
                </Link>
                <button
                  type="button"
                  onClick={() => void handleDelete(doc.id)}
                  aria-label={`Delete ${doc.title}`}
                  className="p-1.5 rounded text-[var(--text-muted)] hover:text-red-400 hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </WorkspaceShell>
  );
}
