import React from 'react';

interface BrewOSWatermarkProps {
  variant?: 'light' | 'dark';
  className?: string;
}

/**
 * Subtle, non-intrusive brand attribution rendered across all BrewOS portals.
 * Uses a clean inline vector coffee-cup monogram with zero loud colors or external links.
 */
export function BrewOSWatermark({
  variant = 'light',
  className = '',
}: BrewOSWatermarkProps) {
  const toneClass =
    variant === 'dark' ? 'text-[#94A3B8]' : 'text-[#6E6359]';

  return (
    <div
      className={`no-print inline-flex items-center justify-center gap-1.5 text-[12px] leading-none tracking-wide font-medium tabular-nums select-none opacity-65 hover:opacity-100 transition-opacity ${toneClass} ${className}`}
    >
      <svg
        viewBox="0 0 20 20"
        fill="none"
        aria-hidden="true"
        className="w-3.5 h-3.5 shrink-0"
      >
        <path
          d="M3.5 7.5H13.5V12.5C13.5 14.7091 11.7091 16.5 9.5 16.5H7.5C5.29086 16.5 3.5 14.7091 3.5 12.5V7.5Z"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
        <path
          d="M13.5 8.75H15C16.1046 8.75 17 9.64543 17 10.75C17 11.8546 16.1046 12.75 15 12.75H13.5"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <path
          d="M6.75 4.75C6.75 4.05 7.25 3.55 7.25 2.85M10.25 4.75C10.25 4.05 10.75 3.55 10.75 2.85"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      </svg>
      <span>Powered by BrewOS</span>
    </div>
  );
}
