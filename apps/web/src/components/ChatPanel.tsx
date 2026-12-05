'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  CheckCheck,
  Clock,
  CornerUpLeft,
  Edit2,
  Paperclip,
  Send,
  Smile,
  Trash2,
  X,
} from 'lucide-react';
import type { MessagePayload } from '@syncroom/shared';
import { API_BASE_URL, apiFetch } from '@/lib/api';
import { ensureSocketConnected, getSocket } from '@/lib/socket';
import { Button, Input, Skeleton } from '@/components/ui/Primitives';
import { useAuthStore } from '@/stores/authStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';

interface OptimisticMessage extends MessagePayload {
  _optimisticStatus?: 'sending' | 'queued' | 'failed';
}

const QUICK_EMOJIS = ['🚀', '👍', '✅', '🔥', '👀'];
const EMPTY_TYPING_USERS: string[] = [];

function sortAndDedupe(list: OptimisticMessage[]): OptimisticMessage[] {
  const byClient = new Map<string, OptimisticMessage>();
  for (const m of list) {
    const existing = byClient.get(m.clientMessageId);
    if (!existing || (!m._optimisticStatus && existing._optimisticStatus)) {
      byClient.set(m.clientMessageId, m);
    } else if (m.deliveryState !== existing.deliveryState || m.editedAt !== existing.editedAt || m.deletedAt !== existing.deletedAt || m.reactions.length !== existing.reactions.length) {
      byClient.set(m.clientMessageId, m);
    }
  }
  return Array.from(byClient.values()).sort((a, b) => {
    if (a.seq > 0 && b.seq > 0) return a.seq - b.seq;
    if (a.seq > 0) return -1;
    if (b.seq > 0) return 1;
    return a.createdAt.localeCompare(b.createdAt);
  });
}

function AttachmentChip({
  att,
}: {
  att: { id: string; filename: string; mimeType: string; sizeBytes: number; url: string };
}) {
  const token = useAuthStore((s) => s.accessToken);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);

  const isImage = att.mimeType.startsWith('image/');

  useEffect(() => {
    if (!isImage || !token) return;
    let cancelled = false;
    let objectUrl: string | null = null;
    fetch(`${API_BASE_URL}${att.url}`, {
      headers: { Authorization: `Bearer ${token}` },
      credentials: 'include',
    })
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (!blob || cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setBlobUrl(objectUrl);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [att.url, isImage, token]);

  const handleDownload = async () => {
    if (!token) return;
    const res = await fetch(`${API_BASE_URL}${att.url}`, {
      headers: { Authorization: `Bearer ${token}` },
      credentials: 'include',
    });
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = att.filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="mt-1.5 inline-flex flex-col gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2 max-w-xs">
      {isImage && blobUrl && (
        <img
          src={blobUrl}
          alt={att.filename}
          className="rounded-md max-h-48 object-contain"
        />
      )}
      <button
        type="button"
        onClick={() => void handleDownload()}
        className="flex items-center gap-2 text-xs text-[var(--accent-hover)] hover:underline cursor-pointer"
      >
        <Paperclip className="w-3.5 h-3.5" />
        <span className="truncate">{att.filename}</span>
        <span className="text-[10px] text-[var(--text-muted)]">
          ({Math.max(1, Math.round(att.sizeBytes / 1024))} KB)
        </span>
      </button>
    </div>
  );
}

export function ChatPanel({
  workspaceId,
  channelId,
}: {
  workspaceId: string;
  channelId: string;
}) {
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const connectionState = useWorkspaceStore((s) => s.connectionState);
  const typingUsers = useWorkspaceStore((s) => s.typingByChannel[channelId]) ?? EMPTY_TYPING_USERS;
  const offlineQueue = useWorkspaceStore((s) => s.offlineQueue);
  const updateLastSeenSeq = useWorkspaceStore((s) => s.updateLastSeenSeq);
  const enqueueOfflineMessage = useWorkspaceStore((s) => s.enqueueOfflineMessage);
  const addToast = useWorkspaceStore((s) => s.addToast);

  const [messages, setMessages] = useState<OptimisticMessage[]>([]);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState<OptimisticMessage | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [pendingAttachments, setPendingAttachments] = useState<
    Array<{ id: string; filename: string; mimeType: string; sizeBytes: number; url: string }>
  >([]);
  const [uploading, setUploading] = useState(false);

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { isLoading } = useQuery({
    queryKey: ['messages', channelId],
    queryFn: async () => {
      const res = await apiFetch<{ messages: MessagePayload[]; nextCursor: number | null }>(
        `/api/channels/${channelId}/messages?limit=50`,
      );
      setMessages((prev) => {
        const queuedForChannel = offlineQueue
          .filter((q) => q.channelId === channelId)
          .map(
            (q): OptimisticMessage => ({
              id: q.clientMessageId,
              channelId,
              authorId: user?.id || '',
              author: {
                id: user?.id || '',
                name: user?.name || 'You',
                email: user?.email || '',
                avatarUrl: user?.avatarUrl ?? null,
              },
              clientMessageId: q.clientMessageId,
              seq: 0,
              content: q.content,
              deliveryState: 'PERSISTED',
              parentId: q.parentId ?? null,
              editedAt: null,
              deletedAt: null,
              createdAt: q.createdAt,
              reactions: [],
              attachments: [],
              _optimisticStatus: 'queued',
            }),
          );
        const existingFailed = prev.filter((m) => m._optimisticStatus === 'failed');
        return sortAndDedupe([...res.messages, ...queuedForChannel, ...existingFailed]);
      });
      setNextCursor(res.nextCursor);

      const maxSeq = res.messages.reduce((max, m) => Math.max(max, m.seq), 0);
      if (maxSeq > 0) {
        updateLastSeenSeq(channelId, maxSeq);
        const sock = getSocket();
        if (sock?.connected) {
          sock.emit('message:read', { channelId, seq: maxSeq });
        } else {
          void apiFetch(`/api/channels/${channelId}/read`, {
            method: 'POST',
            body: JSON.stringify({ seq: maxSeq }),
          }).catch(() => {});
        }
        void queryClient.invalidateQueries({ queryKey: ['channels', workspaceId] });
      }
      return res;
    },
    enabled: Boolean(channelId && user),
  });

  useEffect(() => {
    const sock = ensureSocketConnected();
    if (!sock) return;

    sock.emit('channel:join', { channelId });

    const onNewMessage = (msg: MessagePayload) => {
      if (msg.channelId !== channelId) return;
      setMessages((prev) => sortAndDedupe([...prev, msg]));
      updateLastSeenSeq(channelId, msg.seq);

      if (msg.authorId !== user?.id) {
        sock.emit('message:ack_delivered', { messageId: msg.id });
        sock.emit('message:read', { channelId, seq: msg.seq });
      }
      void queryClient.invalidateQueries({ queryKey: ['channels', workspaceId] });
    };

    const onUpdatedMessage = (msg: MessagePayload) => {
      if (msg.channelId !== channelId) return;
      setMessages((prev) =>
        prev.map((m) => (m.id === msg.id || m.clientMessageId === msg.clientMessageId ? msg : m)),
      );
    };

    const onStateChange = (payload: {
      messageId: string;
      channelId: string;
      deliveryState: MessagePayload['deliveryState'];
    }) => {
      if (payload.channelId !== channelId) return;
      setMessages((prev) =>
        prev.map((m) =>
          m.id === payload.messageId ? { ...m, deliveryState: payload.deliveryState } : m,
        ),
      );
    };

    const onReadReceipt = (payload: {
      channelId: string;
      userId: string;
      lastReadSeq: number;
    }) => {
      if (payload.channelId !== channelId || payload.userId === user?.id) return;
      setMessages((prev) =>
        prev.map((m) =>
          m.seq > 0 && m.seq <= payload.lastReadSeq && m.authorId === user?.id
            ? { ...m, deliveryState: 'READ' }
            : m,
        ),
      );
    };

    sock.on('message:new', onNewMessage);
    sock.on('message:updated', onUpdatedMessage);
    sock.on('message:state', onStateChange);
    sock.on('channel:read_receipt', onReadReceipt);

    return () => {
      sock.emit('channel:leave', { channelId });
      sock.off('message:new', onNewMessage);
      sock.off('message:updated', onUpdatedMessage);
      sock.off('message:state', onStateChange);
      sock.off('channel:read_receipt', onReadReceipt);
    };
  }, [channelId, workspaceId, user?.id, queryClient, updateLastSeenSeq]);

  // Also refresh when offline queue empties
  useEffect(() => {
    const queuedIds = new Set(offlineQueue.map((q) => q.clientMessageId));
    setMessages((prev) =>
      prev.map((m) =>
        m._optimisticStatus === 'queued' && !queuedIds.has(m.clientMessageId)
          ? { ...m, _optimisticStatus: undefined }
          : m,
      ),
    );
  }, [offlineQueue]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  const loadOlder = async () => {
    if (!nextCursor || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const res = await apiFetch<{ messages: MessagePayload[]; nextCursor: number | null }>(
        `/api/channels/${channelId}/messages?cursor=${nextCursor}&limit=50`,
      );
      setMessages((prev) => sortAndDedupe([...res.messages, ...prev]));
      setNextCursor(res.nextCursor);
    } finally {
      setLoadingOlder(false);
    }
  };

  const emitTyping = useCallback(
    (isTyping: boolean) => {
      const sock = getSocket();
      if (!sock?.connected) return;
      sock.emit(isTyping ? 'typing:start' : 'typing:stop', { channelId });
    },
    [channelId],
  );

  const handleDraftChange = (value: string) => {
    setDraft(value);
    emitTyping(true);
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = setTimeout(() => emitTyping(false), 2000);
  };

  const handleUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await apiFetch<{
        attachment: {
          id: string;
          filename: string;
          mimeType: string;
          sizeBytes: number;
          url: string;
        };
      }>(`/api/channels/${channelId}/attachments`, {
        method: 'POST',
        body: formData,
      });
      setPendingAttachments((prev) => [...prev, res.attachment]);
    } catch (err) {
      addToast({
        title: 'Upload failed',
        description: err instanceof Error ? err.message : 'Unsupported file',
        variant: 'error',
      });
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const content = draft.trim();
    if (!content || !user) return;

    const clientMessageId = crypto.randomUUID();
    const attachmentIds = pendingAttachments.map((a) => a.id);
    const parent = replyTo;

    const optimistic: OptimisticMessage = {
      id: clientMessageId,
      channelId,
      authorId: user.id,
      author: {
        id: user.id,
        name: user.name,
        email: user.email,
        avatarUrl: user.avatarUrl,
      },
      clientMessageId,
      seq: 0,
      content,
      deliveryState: 'PERSISTED',
      parentId: parent?.id ?? null,
      parent: parent
        ? { id: parent.id, content: parent.content, author: { id: parent.author.id, name: parent.author.name } }
        : null,
      editedAt: null,
      deletedAt: null,
      createdAt: new Date().toISOString(),
      reactions: [],
      attachments: pendingAttachments,
      _optimisticStatus: connectionState === 'connected' ? 'sending' : 'queued',
    };

    setMessages((prev) => sortAndDedupe([...prev, optimistic]));
    setDraft('');
    setReplyTo(null);
    setPendingAttachments([]);
    emitTyping(false);

    const sock = getSocket();
    const isBrowserOffline = typeof navigator !== 'undefined' && !navigator.onLine;
    if (!sock?.connected || isBrowserOffline) {
      optimistic._optimisticStatus = 'queued';
      setMessages((prev) => sortAndDedupe([...prev, optimistic]));
      enqueueOfflineMessage({
        clientMessageId,
        channelId,
        content,
        parentId: parent?.id ?? null,
        attachmentIds,
        createdAt: optimistic.createdAt,
      });
      return;
    }

    sock.emit(
      'message:send',
      {
        channelId,
        clientMessageId,
        content,
        parentId: parent?.id ?? null,
        attachmentIds,
      },
      (ack: { ok: boolean; message?: MessagePayload; error?: string }) => {
        if (ack?.ok && ack.message) {
          setMessages((prev) =>
            sortAndDedupe(
              prev.map((m) =>
                m.clientMessageId === clientMessageId
                  ? { ...ack.message!, deliveryState: 'ACCEPTED' }
                  : m,
              ),
            ),
          );
          updateLastSeenSeq(channelId, ack.message.seq);
        } else {
          // Optimistic rollback indicator
          setMessages((prev) =>
            prev.map((m) =>
              m.clientMessageId === clientMessageId ? { ...m, _optimisticStatus: 'failed' } : m,
            ),
          );
          addToast({
            title: 'Message failed to send',
            description: ack?.error || 'Please retry',
            variant: 'error',
          });
        }
      },
    );
  };

  const handleSaveEdit = async (messageId: string) => {
    if (!editDraft.trim()) return;
    try {
      const res = await apiFetch<{ message: MessagePayload }>(`/api/messages/${messageId}`, {
        method: 'PATCH',
        body: JSON.stringify({ content: editDraft.trim() }),
      });
      setMessages((prev) => prev.map((m) => (m.id === messageId ? res.message : m)));
      setEditingId(null);
    } catch (err) {
      addToast({
        title: 'Edit failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  const handleDelete = async (messageId: string) => {
    try {
      const res = await apiFetch<{ message: MessagePayload }>(`/api/messages/${messageId}`, {
        method: 'DELETE',
      });
      setMessages((prev) => prev.map((m) => (m.id === messageId ? res.message : m)));
    } catch (err) {
      addToast({
        title: 'Delete failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  const handleReact = async (messageId: string, emoji: string) => {
    try {
      const res = await apiFetch<{ message: MessagePayload }>(
        `/api/messages/${messageId}/reactions`,
        {
          method: 'POST',
          body: JSON.stringify({ emoji }),
        },
      );
      setMessages((prev) => prev.map((m) => (m.id === messageId ? res.message : m)));
    } catch {
      // ignore
    }
  };

  const otherTyping = useMemo(
    () => typingUsers.filter((id) => id !== user?.id),
    [typingUsers, user?.id],
  );

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
        {nextCursor && (
          <div className="flex justify-center">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void loadOlder()}
              disabled={loadingOlder}
            >
              {loadingOlder ? 'Loading...' : 'Load older messages'}
            </Button>
          </div>
        )}

        {isLoading ? (
          <div className="space-y-4 py-4">
            <Skeleton className="h-12 w-3/4" />
            <Skeleton className="h-12 w-2/3" />
            <Skeleton className="h-12 w-4/5" />
          </div>
        ) : messages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center py-16 space-y-2">
            <div className="text-sm font-medium text-[var(--text-primary)]">
              No messages yet
            </div>
            <p className="text-xs text-[var(--text-muted)] max-w-sm">
              Messages sent here are assigned an atomic sequence number and persisted to PostgreSQL
              before acknowledgement.
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            const isOwn = msg.authorId === user?.id;
            const isDeleted = Boolean(msg.deletedAt);
            return (
              <div
                key={msg.clientMessageId}
                className={`group rounded-xl px-3.5 py-2.5 transition-colors hover:bg-[var(--bg-surface)] ${
                  msg._optimisticStatus === 'failed' ? 'border border-red-500/40 bg-red-500/5' : ''
                }`}
              >
                {msg.parent && (
                  <div className="mb-1.5 pl-2.5 border-l-2 border-[var(--accent)] text-xs text-[var(--text-muted)] truncate">
                    Replying to <strong>{msg.parent.author.name}</strong>: {msg.parent.content}
                  </div>
                )}

                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <div className="w-8 h-8 rounded-full bg-[var(--accent-soft)] text-[var(--accent-hover)] flex items-center justify-center text-xs font-semibold shrink-0 mt-0.5">
                      {msg.author.name.slice(0, 2).toUpperCase()}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-semibold text-[var(--text-primary)]">
                          {msg.author.name}
                        </span>
                        <span className="text-[11px] text-[var(--text-muted)]">
                          {new Date(msg.createdAt).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                        {msg.seq > 0 && (
                          <span className="text-[10px] font-mono text-[var(--text-muted)]">
                            #{msg.seq}
                          </span>
                        )}
                        {msg.editedAt && !isDeleted && (
                          <span className="text-[10px] text-[var(--text-muted)]">(edited)</span>
                        )}
                        {isOwn && (
                          <span className="inline-flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
                            {msg._optimisticStatus === 'queued' ? (
                              <>
                                <Clock className="w-3 h-3 text-amber-400" />
                                <span className="text-amber-400">Queued (offline)</span>
                              </>
                            ) : msg._optimisticStatus === 'sending' ? (
                              <span>Sending...</span>
                            ) : msg._optimisticStatus === 'failed' ? (
                              <span className="text-red-400">Failed</span>
                            ) : msg.deliveryState === 'READ' ? (
                              <CheckCheck className="w-3.5 h-3.5 text-emerald-400" />
                            ) : (
                              <Check className="w-3 h-3" />
                            )}
                          </span>
                        )}
                      </div>

                      {editingId === msg.id ? (
                        <div className="mt-1.5 flex gap-2">
                          <Input
                            value={editDraft}
                            onChange={(e) => setEditDraft(e.target.value)}
                            className="h-8 text-xs"
                          />
                          <Button size="sm" onClick={() => void handleSaveEdit(msg.id)}>
                            Save
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setEditingId(null)}
                          >
                            Cancel
                          </Button>
                        </div>
                      ) : (
                        <p
                          className={`text-sm mt-0.5 whitespace-pre-wrap break-words ${
                            isDeleted
                              ? 'italic text-[var(--text-muted)]'
                              : 'text-[var(--text-primary)]'
                          }`}
                        >
                          {msg.content}
                        </p>
                      )}

                      {msg.attachments.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {msg.attachments.map((att) => (
                            <AttachmentChip key={att.id} att={att} />
                          ))}
                        </div>
                      )}

                      {msg.reactions.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 mt-2">
                          {msg.reactions.map((r) => {
                            const reacted = user ? r.userIds.includes(user.id) : false;
                            return (
                              <button
                                key={r.emoji}
                                type="button"
                                onClick={() => void handleReact(msg.id, r.emoji)}
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs border cursor-pointer ${
                                  reacted
                                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                                    : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
                                }`}
                              >
                                <span>{r.emoji}</span>
                                <span>{r.count}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>

                  {!isDeleted && !msg._optimisticStatus && (
                    <div className="opacity-0 group-hover:opacity-100 flex items-center gap-0.5 transition-opacity">
                      {QUICK_EMOJIS.slice(0, 3).map((emoji) => (
                        <button
                          key={emoji}
                          type="button"
                          onClick={() => void handleReact(msg.id, emoji)}
                          className="p-1 rounded hover:bg-[var(--bg-hover)] text-xs cursor-pointer"
                          title={`React ${emoji}`}
                        >
                          {emoji}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => setReplyTo(msg)}
                        className="p-1.5 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                        title="Reply"
                      >
                        <CornerUpLeft className="w-3.5 h-3.5" />
                      </button>
                      {isOwn && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(msg.id);
                              setEditDraft(msg.content);
                            }}
                            className="p-1.5 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                            title="Edit"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDelete(msg.id)}
                            className="p-1.5 rounded text-[var(--text-muted)] hover:text-red-400 hover:bg-[var(--bg-hover)] cursor-pointer"
                            title="Delete"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      <div className="px-5 pb-4 pt-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        {otherTyping.length > 0 && (
          <div className="text-[11px] text-[var(--text-secondary)] mb-1.5 flex items-center gap-1.5">
            <Smile className="w-3 h-3 text-[var(--accent-hover)]" />
            <span>
              {otherTyping.length === 1
                ? 'A teammate is typing...'
                : `${otherTyping.length} teammates are typing...`}
            </span>
          </div>
        )}

        {replyTo && (
          <div className="mb-2 flex items-center justify-between rounded-lg bg-[var(--bg-elevated)] px-3 py-1.5 text-xs">
            <span className="truncate text-[var(--text-secondary)]">
              Replying to <strong>{replyTo.author.name}</strong>: {replyTo.content}
            </span>
            <button
              type="button"
              onClick={() => setReplyTo(null)}
              className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {pendingAttachments.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2">
            {pendingAttachments.map((a) => (
              <span
                key={a.id}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1 text-xs"
              >
                <Paperclip className="w-3 h-3" />
                <span>{a.filename}</span>
                <button
                  type="button"
                  onClick={() =>
                    setPendingAttachments((prev) => prev.filter((item) => item.id !== a.id))
                  }
                  className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
        )}

        <form onSubmit={handleSend} className="flex items-center gap-2">
          <label
            title="Attach file or image"
            className="h-9 w-9 shrink-0 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-app)] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <Paperclip className="w-4 h-4" />
            <input
              type="file"
              className="hidden"
              onChange={(e) => void handleUploadFile(e)}
              disabled={uploading}
            />
          </label>
          <Input
            value={draft}
            onChange={(e) => handleDraftChange(e.target.value)}
            placeholder={
              connectionState === 'connected'
                ? 'Write a message... (Enter to send)'
                : 'Offline — message will be queued and flushed on reconnect'
            }
            maxLength={4000}
          />
          <Button type="submit" disabled={!draft.trim() || uploading}>
            <Send className="w-4 h-4" />
            <span className="hidden sm:inline">Send</span>
          </Button>
        </form>
      </div>
    </div>
  );
}
