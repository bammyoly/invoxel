/**
 * Brand marks.
 *
 * The glyph is an abstracted receipt — a sheet with ruled lines and a settling
 * arrow. Drawn in the accent orange and warm amber so it belongs to the cream
 * palette rather than sitting on top of it; an earlier cyan→violet version was
 * left over from the first dark theme and read as a foreign object on a warm
 * page. Single-colour capable via `mono`.
 */

export function Mark({ className = 'h-8 w-8', mono = false }) {
  const gid = mono ? 'invoxel-mark-mono' : 'invoxel-mark';

  return (
    <svg viewBox="0 0 40 40" fill="none" className={className} aria-hidden>
      <defs>
        <linearGradient id={gid} x1="6" y1="4" x2="34" y2="36" gradientUnits="userSpaceOnUse">
          <stop stopColor={mono ? 'currentColor' : '#d1541b'} />
          <stop offset="1" stopColor={mono ? 'currentColor' : '#e0a63c'} />
        </linearGradient>
      </defs>

      {/* Tile */}
      <rect x="1.5" y="1.5" width="37" height="37" rx="11"
            stroke={`url(#${gid})`} strokeWidth="1.6" opacity="0.55" />
      <rect x="1.5" y="1.5" width="37" height="37" rx="11"
            fill={`url(#${gid})`} opacity="0.1" />

      {/* Sheet */}
      <path d="M12 10.5h11.5a2 2 0 0 1 2 2v15a2 2 0 0 1-2 2H12a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2Z"
            stroke={`url(#${gid})`} strokeWidth="1.7" strokeLinejoin="round" />

      {/* Ruled lines */}
      <path d="M13.5 16h8M13.5 20h6" stroke={`url(#${gid})`} strokeWidth="1.5"
            strokeLinecap="round" opacity="0.7" />

      {/* Settlement arrow */}
      <path d="M22 25.5h5.5M25 22.5l3 3-3 3" stroke={`url(#${gid})`} strokeWidth="1.7"
            strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Wordmark({ className = '', compact = false }) {
  return (
    <span className={`flex items-center gap-2.5 ${className}`}>
      <Mark className="h-7 w-7" />
      <span className="text-[15px] font-semibold tracking-[-0.02em] text-ink">
        {compact ? 'INVOXEL' : 'INVOXEL'}
      </span>
    </span>
  );
}

/** Decorative: a floating panel tile used behind hero statistics. */
export function GridTexture({ className = '' }) {
  return (
    <svg className={className} aria-hidden>
      <defs>
        <pattern id="invoxel-grid" width="26" height="26" patternUnits="userSpaceOnUse">
          <path d="M26 0H0V26" fill="none" stroke="white" strokeWidth="0.5" opacity="0.05" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#invoxel-grid)" />
    </svg>
  );
}
