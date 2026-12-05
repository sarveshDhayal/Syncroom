'use client';

import React from 'react';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ChatPanel } from '@/components/ChatPanel';
import { WorkspaceShell } from '@/components/WorkspaceShell';
import { apiFetch } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';

export default function ChannelPage() {
  const { workspaceId, channelId } = useParams<{
    workspaceId: string;
    channelId: string;
  }>();
  const user = useAuthStore((s) => s.user);

  const { data } = useQuery({
    queryKey: ['channels', workspaceId],
    queryFn: () =>
      apiFetch<{
        channels: Array<{
          id: string;
          name: string;
          type: 'PUBLIC' | 'PRIVATE' | 'DM';
          members?: Array<{ id: string; name: string }>;
        }>;
      }>(`/api/workspaces/${workspaceId}/channels`),
    enabled: Boolean(user),
  });

  const channel = data?.channels.find((c) => c.id === channelId);
  const title = channel
    ? channel.type === 'DM'
      ? channel.members?.find((m) => m.id !== user?.id)?.name || 'Direct Message'
      : `#${channel.name}`
    : 'Channel';

  return (
    <WorkspaceShell workspaceId={workspaceId} title={title}>
      <ChatPanel workspaceId={workspaceId} channelId={channelId} />
    </WorkspaceShell>
  );
}
