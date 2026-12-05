'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Calendar,
  FileText,
  MessageSquare,
  Plus,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { TASK_PRIORITIES, TASK_STATUSES, type TaskPriority, type TaskStatus } from '@syncroom/shared';
import { WorkspaceShell } from '@/components/WorkspaceShell';
import { Badge, Button, Input, Skeleton } from '@/components/ui/Primitives';
import { ApiError, apiFetch } from '@/lib/api';
import { ensureSocketConnected } from '@/lib/socket';
import { useWorkspaceStore } from '@/stores/workspaceStore';

interface TaskSummary {
  id: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  position: number;
  assigneeId: string | null;
  assignee: { id: string; name: string; email: string } | null;
  creator: { id: string; name: string };
  deadline: string | null;
  linkedMessage: { id: string; channelId: string; content: string; seq: number } | null;
  linkedDocument: { id: string; title: string } | null;
  commentCount: number;
}

interface TaskDetail extends TaskSummary {
  comments: Array<{
    id: string;
    content: string;
    createdAt: string;
    author: { id: string; name: string };
  }>;
  activities: Array<{
    id: string;
    action: string;
    metadata: unknown;
    createdAt: string;
    actor: { id: string; name: string };
  }>;
}

const COLUMN_LABEL: Record<TaskStatus, string> = {
  TODO: 'To Do',
  IN_PROGRESS: 'In Progress',
  IN_REVIEW: 'In Review',
  DONE: 'Done',
};

const PRIORITY_VARIANT: Record<TaskPriority, 'default' | 'accent' | 'warning' | 'danger'> = {
  LOW: 'default',
  MEDIUM: 'accent',
  HIGH: 'warning',
  URGENT: 'danger',
};

export default function KanbanBoardPage() {
  const { workspaceId } = useParams<{ workspaceId: string }>();
  const queryClient = useQueryClient();
  const addToast = useWorkspaceStore((s) => s.addToast);

  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('MEDIUM');
  const [assigneeId, setAssigneeId] = useState('');
  const [deadline, setDeadline] = useState('');
  const [linkedDocumentId, setLinkedDocumentId] = useState('');

  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [commentText, setCommentText] = useState('');
  const [draggedTaskId, setDraggedTaskId] = useState<string | null>(null);

  const { data: tasksData, isLoading } = useQuery({
    queryKey: ['tasks', workspaceId],
    queryFn: () => apiFetch<{ tasks: TaskSummary[] }>(`/api/workspaces/${workspaceId}/tasks`),
  });

  const { data: membersData } = useQuery({
    queryKey: ['members', workspaceId],
    queryFn: () =>
      apiFetch<{ members: Array<{ userId: string; user: { id: string; name: string } }> }>(
        `/api/workspaces/${workspaceId}/members`,
      ),
  });

  const { data: docsData } = useQuery({
    queryKey: ['documents', workspaceId],
    queryFn: () =>
      apiFetch<{ documents: Array<{ id: string; title: string }> }>(
        `/api/workspaces/${workspaceId}/documents`,
      ),
  });

  const { data: detailData } = useQuery({
    queryKey: ['task-detail', selectedTaskId],
    queryFn: () => apiFetch<{ task: TaskDetail }>(`/api/tasks/${selectedTaskId}`),
    enabled: Boolean(selectedTaskId),
  });

  useEffect(() => {
    const sock = ensureSocketConnected();
    if (!sock) return;
    const onTaskUpdate = (payload: { workspaceId: string }) => {
      if (payload.workspaceId === workspaceId) {
        void queryClient.invalidateQueries({ queryKey: ['tasks', workspaceId] });
        if (selectedTaskId) {
          void queryClient.invalidateQueries({ queryKey: ['task-detail', selectedTaskId] });
        }
      }
    };
    sock.on('task:updated', onTaskUpdate);
    return () => {
      sock.off('task:updated', onTaskUpdate);
    };
  }, [workspaceId, selectedTaskId, queryClient]);

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch(`/api/workspaces/${workspaceId}/tasks`, {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim() || undefined,
          priority,
          assigneeId: assigneeId || null,
          deadline: deadline ? new Date(deadline).toISOString() : null,
          linkedDocumentId: linkedDocumentId || null,
        }),
      });
      setTitle('');
      setDescription('');
      setAssigneeId('');
      setDeadline('');
      setLinkedDocumentId('');
      setShowCreate(false);
      await queryClient.invalidateQueries({ queryKey: ['tasks', workspaceId] });
      addToast({ title: 'Task created', variant: 'success' });
    } catch (err) {
      addToast({
        title: 'Create failed',
        description: err instanceof ApiError ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  const handleMoveStatus = async (taskId: string, status: TaskStatus) => {
    try {
      await apiFetch(`/api/tasks/${taskId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      await queryClient.invalidateQueries({ queryKey: ['tasks', workspaceId] });
      if (selectedTaskId === taskId) {
        await queryClient.invalidateQueries({ queryKey: ['task-detail', taskId] });
      }
    } catch (err) {
      addToast({
        title: 'Move failed',
        description: err instanceof ApiError ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTaskId || !commentText.trim()) return;
    await apiFetch(`/api/tasks/${selectedTaskId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ content: commentText.trim() }),
    });
    setCommentText('');
    await queryClient.invalidateQueries({ queryKey: ['task-detail', selectedTaskId] });
    await queryClient.invalidateQueries({ queryKey: ['tasks', workspaceId] });
  };

  const handleDeleteTask = async (taskId: string) => {
    await apiFetch(`/api/tasks/${taskId}`, { method: 'DELETE' });
    setSelectedTaskId(null);
    await queryClient.invalidateQueries({ queryKey: ['tasks', workspaceId] });
  };

  const tasks = tasksData?.tasks ?? [];

  return (
    <WorkspaceShell workspaceId={workspaceId} title="Kanban Board">
      <div className="p-5 flex-1 flex flex-col min-h-0 gap-4 overflow-hidden">
        <div className="flex items-center justify-between">
          <div className="text-xs text-[var(--text-secondary)]">
            Drag cards across columns or click a card to assign, comment, and inspect activity.
          </div>
          <Button size="sm" onClick={() => setShowCreate(true)}>
            <Plus className="w-4 h-4" />
            New Task
          </Button>
        </div>

        {isLoading ? (
          <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <Skeleton className="h-64" />
            <Skeleton className="h-64" />
            <Skeleton className="h-64" />
            <Skeleton className="h-64" />
          </div>
        ) : (
          <div className="flex-1 grid sm:grid-cols-2 xl:grid-cols-4 gap-4 min-h-0 overflow-y-auto pb-4">
            {TASK_STATUSES.map((status) => {
              const colTasks = tasks.filter((t) => t.status === status);
              return (
                <div
                  key={status}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => {
                    if (draggedTaskId) {
                      void handleMoveStatus(draggedTaskId, status);
                      setDraggedTaskId(null);
                    }
                  }}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 flex flex-col gap-3 min-h-[280px]"
                >
                  <div className="flex items-center justify-between px-1">
                    <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                      {COLUMN_LABEL[status]}
                    </span>
                    <Badge>{colTasks.length}</Badge>
                  </div>

                  <div className="space-y-2.5 flex-1">
                    {colTasks.map((t) => (
                      <div
                        key={t.id}
                        draggable
                        onDragStart={() => setDraggedTaskId(t.id)}
                        onClick={() => setSelectedTaskId(t.id)}
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3 space-y-2 hover:border-[var(--border-strong)] cursor-pointer transition-colors"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-xs font-semibold leading-snug">{t.title}</span>
                          <Badge variant={PRIORITY_VARIANT[t.priority]}>{t.priority}</Badge>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)]">
                          {t.assignee && <span>@{t.assignee.name}</span>}
                          {t.deadline && (
                            <span className="inline-flex items-center gap-1">
                              <Calendar className="w-3 h-3" />
                              {new Date(t.deadline).toLocaleDateString()}
                            </span>
                          )}
                          {t.linkedDocument && (
                            <span className="inline-flex items-center gap-1 text-[var(--accent-hover)]">
                              <FileText className="w-3 h-3" />
                              {t.linkedDocument.title}
                            </span>
                          )}
                          {t.commentCount > 0 && (
                            <span className="inline-flex items-center gap-1">
                              <MessageSquare className="w-3 h-3" />
                              {t.commentCount}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {showCreate && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateTask}
            className="max-w-md w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">Create Task</h2>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="text-[var(--text-muted)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <Input
              required
              placeholder="Task title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <textarea
              placeholder="Description (optional)"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-app)] p-3 text-xs focus:border-[var(--accent)] focus:outline-none"
            />
            <div className="grid grid-cols-2 gap-3">
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as TaskPriority)}
                className="h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-app)] px-2.5 text-xs"
              >
                {TASK_PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    Priority: {p}
                  </option>
                ))}
              </select>
              <select
                value={assigneeId}
                onChange={(e) => setAssigneeId(e.target.value)}
                className="h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-app)] px-2.5 text-xs"
              >
                <option value="">Unassigned</option>
                {(membersData?.members ?? []).map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.user.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Input
                type="date"
                value={deadline}
                onChange={(e) => setDeadline(e.target.value)}
              />
              <select
                value={linkedDocumentId}
                onChange={(e) => setLinkedDocumentId(e.target.value)}
                className="h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-app)] px-2.5 text-xs"
              >
                <option value="">Link Note (optional)</option>
                {(docsData?.documents ?? []).map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" size="sm" onClick={() => setShowCreate(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm">
                Create Task
              </Button>
            </div>
          </form>
        </div>
      )}

      {selectedTaskId && detailData?.task && (
        <div
          className="fixed inset-0 z-50 bg-black/60 flex justify-end"
          onClick={() => setSelectedTaskId(null)}
        >
          <div
            className="max-w-md w-full bg-[var(--bg-surface)] border-l border-[var(--border-strong)] p-6 flex flex-col gap-5 overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold">{detailData.task.title}</h2>
                <p className="text-xs text-[var(--text-muted)] mt-0.5">
                  Created by {detailData.task.creator.name}
                </p>
              </div>
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void handleDeleteTask(detailData.task.id)}
                  aria-label="Delete task"
                >
                  <Trash2 className="w-4 h-4 text-red-400" />
                </Button>
                <button
                  type="button"
                  onClick={() => setSelectedTaskId(null)}
                  className="p-1 text-[var(--text-muted)] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {detailData.task.description && (
              <p className="text-xs text-[var(--text-secondary)] whitespace-pre-wrap">
                {detailData.task.description}
              </p>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-[11px] text-[var(--text-muted)]">Status</label>
                <select
                  aria-label="Task status"
                  value={detailData.task.status}
                  onChange={(e) =>
                    void handleMoveStatus(detailData.task.id, e.target.value as TaskStatus)
                  }
                  className="w-full h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-app)] px-2 text-xs"
                >
                  {TASK_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {COLUMN_LABEL[s]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-[var(--text-muted)]">Priority</label>
                <div>
                  <Badge variant={PRIORITY_VARIANT[detailData.task.priority]}>
                    {detailData.task.priority}
                  </Badge>
                </div>
              </div>
            </div>

            {detailData.task.linkedDocument && (
              <Link
                href={`/app/${workspaceId}/notes/${detailData.task.linkedDocument.id}`}
                className="text-xs text-[var(--accent-hover)] hover:underline flex items-center gap-1.5"
              >
                <FileText className="w-3.5 h-3.5" />
                Linked Note: {detailData.task.linkedDocument.title}
              </Link>
            )}

            <div className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
              <h3 className="text-xs font-semibold">Comments</h3>
              <div className="space-y-2">
                {detailData.task.comments.map((c) => (
                  <div
                    key={c.id}
                    className="rounded-lg bg-[var(--bg-elevated)] p-2.5 text-xs space-y-1"
                  >
                    <div className="flex justify-between text-[10px] text-[var(--text-muted)]">
                      <strong>{c.author.name}</strong>
                      <span>{new Date(c.createdAt).toLocaleTimeString()}</span>
                    </div>
                    <p>{c.content}</p>
                  </div>
                ))}
              </div>
              <form onSubmit={handleAddComment} className="flex gap-2">
                <Input
                  value={commentText}
                  onChange={(e) => setCommentText(e.target.value)}
                  placeholder="Add comment..."
                  className="h-8 text-xs"
                />
                <Button type="submit" size="sm">
                  <Send className="w-3.5 h-3.5" />
                </Button>
              </form>
            </div>

            <div className="space-y-2 border-t border-[var(--border-subtle)] pt-4">
              <h3 className="text-xs font-semibold">Activity History</h3>
              <div className="space-y-1.5 text-[11px] text-[var(--text-secondary)]">
                {detailData.task.activities.map((a) => (
                  <div key={a.id} className="flex justify-between gap-2">
                    <span>
                      <strong>{a.actor.name}</strong>: {a.action}
                    </span>
                    <span className="text-[var(--text-muted)]">
                      {new Date(a.createdAt).toLocaleTimeString()}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </WorkspaceShell>
  );
}
