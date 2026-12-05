import React from 'react';

interface SyncroomLogoProps {
  size?: number;
  showWordmark?: boolean;
  className?: string;
}

export function SyncroomLogo({ size = 28, showWordmark = true, className = '' }: SyncroomLogoProps) {
  return (
    <span className={`inline-flex items-center gap-2.5 select-none ${className}`}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 36 36"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <rect width="36" height="36" rx="9" fill="#0f172a" />
        <rect
          x="1"
          y="1"
          width="34"
          height="34"
          rx="8"
          stroke="#6366f1"
          strokeOpacity="0.45"
          strokeWidth="1.5"
        />
        <circle cx="12" cy="18" r="4.5" fill="#6366f1" />
        <circle cx="24" cy="12" r="3.5" fill="#38bdf8" />
        <circle cx="24" cy="24" r="3.5" fill="#10b981" />
        <path
          d="M16 16L21 13.5M16 20L21 22.5"
          stroke="#e2e8f0"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
      {showWordmark && (
        <span className="font-semibold tracking-tight text-[15px] text-[var(--text-primary)]">
          Syncroom
        </span>
      )}
    </span>
  );
}
