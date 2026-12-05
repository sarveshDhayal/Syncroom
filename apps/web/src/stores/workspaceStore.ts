import { create } from 'zustand';
import type { PresenceEntry } from '@syncroom/shared';

export type ConnectionState = 'connected' | 'reconnecting' | 'offline';
export type ThemeMode = 'dark' | 'light' | 'system';

export interface QueuedMessage {
  clientMessageId: string;
  channelId: string;
  content: string;
  parentId?: string | null;
  attachmentIds?: string[];
  createdAt: string;
}

export interface ToastItem {
  id: string;
  title: string;
  description?: string;
  variant?: 'default' | 'success' | 'error';
}

const OFFLINE_QUEUE_KEY = 'syncroom_offline_queue_v1';
const THEME_KEY = 'syncroom_theme_v1';

function loadQueueFromStorage(): QueuedMessage[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(OFFLINE_QUEUE_KEY);
    return raw ? (JSON.parse(raw) as QueuedMessage[]) : [];
  } catch {
    return [];
  }
}

function saveQueueToStorage(queue: QueuedMessage[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
  } catch {
    // ignore quota errors
  }
}

interface WorkspaceUiState {
  connectionState: ConnectionState;
  theme: ThemeMode;
  resolvedTheme: 'dark' | 'light';
  presenceByUser: Record<string, PresenceEntry>;
  typingByChannel: Record<string, string[]>;
  lastSeenSeqByChannel: Record<string, number>;
  offlineQueue: QueuedMessage[];
  toasts: ToastItem[];
  commandPaletteOpen: boolean;

  setConnectionState: (state: ConnectionState) => void;
  setTheme: (theme: ThemeMode) => void;
  setResolvedTheme: (resolved: 'dark' | 'light') => void;
  setPresenceBatch: (entries: PresenceEntry[]) => void;
  upsertPresence: (entry: PresenceEntry) => void;
  setTyping: (channelId: string, userId: string, isTyping: boolean) => void;
  updateLastSeenSeq: (channelId: string, seq: number) => void;
  enqueueOfflineMessage: (msg: QueuedMessage) => void;
  removeQueuedMessage: (clientMessageId: string) => void;
  addToast: (toast: Omit<ToastItem, 'id'>) => void;
  dismissToast: (id: string) => void;
  setCommandPaletteOpen: (open: boolean) => void;
}

export const useWorkspaceStore = create<WorkspaceUiState>((set, get) => ({
  connectionState: 'offline',
  theme:
    (typeof window !== 'undefined'
      ? (window.localStorage.getItem(THEME_KEY) as ThemeMode | null)
      : null) || 'dark',
  resolvedTheme: 'dark',
  presenceByUser: {},
  typingByChannel: {},
  lastSeenSeqByChannel: {},
  offlineQueue: loadQueueFromStorage(),
  toasts: [],
  commandPaletteOpen: false,

  setConnectionState: (connectionState) => set({ connectionState }),
  setTheme: (theme) => {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(THEME_KEY, theme);
    }
    set({ theme });
  },
  setResolvedTheme: (resolvedTheme) => set({ resolvedTheme }),

  setPresenceBatch: (entries) =>
    set((state) => {
      const next = { ...state.presenceByUser };
      for (const e of entries) {
        next[e.userId] = e;
      }
      return { presenceByUser: next };
    }),

  upsertPresence: (entry) =>
    set((state) => ({
      presenceByUser: {
        ...state.presenceByUser,
        [entry.userId]: entry,
      },
    })),

  setTyping: (channelId, userId, isTyping) =>
    set((state) => {
      const current = new Set(state.typingByChannel[channelId] ?? []);
      if (isTyping) {
        current.add(userId);
      } else {
        current.delete(userId);
      }
      return {
        typingByChannel: {
          ...state.typingByChannel,
          [channelId]: Array.from(current),
        },
      };
    }),

  updateLastSeenSeq: (channelId, seq) =>
    set((state) => {
      const prev = state.lastSeenSeqByChannel[channelId] ?? 0;
      if (seq <= prev) return state;
      return {
        lastSeenSeqByChannel: {
          ...state.lastSeenSeqByChannel,
          [channelId]: seq,
        },
      };
    }),

  enqueueOfflineMessage: (msg) => {
    const next = [...get().offlineQueue, msg];
    saveQueueToStorage(next);
    set({ offlineQueue: next });
  },

  removeQueuedMessage: (clientMessageId) => {
    const next = get().offlineQueue.filter((m) => m.clientMessageId !== clientMessageId);
    saveQueueToStorage(next);
    set({ offlineQueue: next });
  },

  addToast: (toast) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    set((state) => ({ toasts: [...state.toasts, { ...toast, id }] }));
    setTimeout(() => {
      get().dismissToast(id);
    }, 4000);
  },

  dismissToast: (id) =>
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    })),

  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
}));
