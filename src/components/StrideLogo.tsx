import { useId } from 'react';

interface StrideLogoProps {
  size?: 'sm' | 'md' | 'lg';
  showWordmark?: boolean;
  className?: string;
}

const ICON_SIZES: Record<'sm' | 'md' | 'lg', string> = {
  sm: 'w-6 h-6',
  md: 'w-8 h-8',
  lg: 'w-10 h-10',
};

const TEXT_SIZES: Record<'sm' | 'md' | 'lg', string> = {
  sm: 'text-sm',
  md: 'text-lg',
  lg: 'text-xl',
};

export function StrideLogo({
  size = 'md',
  showWordmark = true,
  className = '',
}: StrideLogoProps) {
  const gradId = useId();

  return (
    <span className={`inline-flex items-center gap-2.5 whitespace-nowrap shrink-0 ${className}`}>
      <svg
        viewBox="0 0 36 36"
        fill="none"
        aria-hidden="true"
        className={`${ICON_SIZES[size]} shrink-0`}
      >
        <defs>
          <linearGradient id={gradId} x1="4" y1="3" x2="32" y2="33" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#1A6BFF" />
            <stop offset="55%" stopColor="#0B57D0" />
            <stop offset="100%" stopColor="#083B96" />
          </linearGradient>
        </defs>
        <rect x="2" y="2" width="32" height="32" rx="9" fill={`url(#${gradId})`} />
        <path d="M8.8 25.6L11.4 21.6H21.6L19.0 25.6H8.8Z" fill="#B6D4FF" />
        <path d="M11.6 20.0L14.2 16.0H24.4L21.8 20.0H11.6Z" fill="#E3EEFF" />
        <path d="M14.4 14.4L17.0 10.4H27.2L24.6 14.4H14.4Z" fill="#FFFFFF" />
      </svg>
      {showWordmark && (
        <span
          className={`${TEXT_SIZES[size]} font-bold tracking-tight text-slate-900 leading-none`}
        >
          Stride Career
        </span>
      )}
    </span>
  );
}
