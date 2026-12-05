import type { DeliveryState, PresenceStatus } from '../constants';

export interface MessagePayload {
  id: string;
  channelId: string;
  authorId: string;
  author: {
    id: string;
    name: string;
    email: string;
    avatarUrl: string | null;
  };
  clientMessageId: string;
  seq: number;
  content: string;
  deliveryState: DeliveryState;
  parentId: string | null;
  parent?: {
    id: string;
    content: string;
    author: { id: string; name: string };
  } | null;
  editedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
  reactions: Array<{
    emoji: string;
    userIds: string[];
    count: number;
  }>;
  attachments: Array<{
    id: string;
    filename: string;
    mimeType: string;
    sizeBytes: number;
    url: string;
  }>;
}

export interface PresenceEntry {
  userId: string;
  status: PresenceStatus;
  lastSeenAt: string;
}

export interface OpsSnapshot {
  timestamp: string;
  instanceId: string;
  connectedClientsTotal: number;
  connectedClientsByInstance: Record<string, number>;
  messagesPerSecond: number;
  deliveryLatencyMs: {
    p50: number;
    p95: number;
    p99: number;
    sampleCount: number;
  };
  errorRate: number;
  rateLimitHits: number;
  health: {
    postgres: 'up' | 'down';
    redis: 'up' | 'down';
  };
  activeWorkspaces: number;
  topChannels: Array<{
    channelId: string;
    channelName: string;
    workspaceName: string;
    messageCount: number;
  }>;
}
