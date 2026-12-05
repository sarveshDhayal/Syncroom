'use client';

import React from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { useWorkspaceStore, type ThemeMode } from '@/stores/workspaceStore';

export function ThemeToggle() {
  const theme = useWorkspaceStore((s) => s.theme);
  const setTheme = useWorkspaceStore((s) => s.setTheme);

  const cycle = () => {
    const order: ThemeMode[] = ['dark', 'light', 'system'];
    const idx = order.indexOf(theme);
    setTheme(order[(idx + 1) % order.length]!);
  };

  return (
    <button
      type="button"
      onClick={cycle}
      title={`Theme: ${theme}`}
      aria-label={`Switch theme (current: ${theme})`}
      className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer transition-colors"
    >
      {theme === 'dark' ? (
        <Moon className="w-3.5 h-3.5" />
      ) : theme === 'light' ? (
        <Sun className="w-3.5 h-3.5" />
      ) : (
        <Monitor className="w-3.5 h-3.5" />
      )}
      <span className="capitalize hidden sm:inline">{theme}</span>
    </button>
  );
}
