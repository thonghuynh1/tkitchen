import type { JSX, ReactNode } from "react";

interface GlyphProps {
  readonly className?: string | undefined;
}

function SvgFrame({
  children,
  className,
}: Readonly<{ readonly children: ReactNode; readonly className?: string | undefined }>): JSX.Element {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={2}
      viewBox="0 0 24 24"
    >
      {children}
    </svg>
  );
}

function Bot({ className }: GlyphProps): JSX.Element {
  return (
    <SvgFrame className={className}>
      <path d="M12 8V4H8" />
      <rect height="12" rx="2" width="16" x="4" y="8" />
      <path d="M2 14h2" />
      <path d="M20 14h2" />
      <path d="M15 13v2" />
      <path d="M9 13v2" />
    </SvgFrame>
  );
}

function ChatBubbleIcon({ className }: GlyphProps): JSX.Element {
  return (
    <SvgFrame className={className}>
      <path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z" />
    </SvgFrame>
  );
}

function ChatReplyIcon({ className }: GlyphProps): JSX.Element {
  return (
    <SvgFrame className={className}>
      <path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.7.7 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z" />
      <path d="M16 14v-1a2 2 0 0 0-2-2H8" />
      <path d="m11 8-3 3 3 3" />
    </SvgFrame>
  );
}

function Check({ className }: GlyphProps): JSX.Element {
  return (
    <SvgFrame className={className}>
      <path d="M20 6 9 17l-5-5" />
    </SvgFrame>
  );
}

function CheckCircle2({ className }: GlyphProps): JSX.Element {
  return (
    <SvgFrame className={className}>
      <circle cx="12" cy="12" r="10" />
      <path d="m16 9-5.5 5.5L8 12" />
    </SvgFrame>
  );
}

function CircleX({ className }: GlyphProps): JSX.Element {
  return (
    <SvgFrame className={className}>
      <circle cx="12" cy="12" r="10" />
      <path d="m15 9-6 6" />
      <path d="m9 9 6 6" />
    </SvgFrame>
  );
}

function Clock({ className }: GlyphProps): JSX.Element {
  return (
    <SvgFrame className={className}>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 6v6l4 2" />
    </SvgFrame>
  );
}

function CloseIcon({ className }: GlyphProps): JSX.Element {
  return (
    <SvgFrame className={className}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </SvgFrame>
  );
}

function CornerDownRight({ className }: GlyphProps): JSX.Element {
  return (
    <SvgFrame className={className}>
      <path d="m15 10 5 5-5 5" />
      <path d="M4 4v7a4 4 0 0 0 4 4h12" />
    </SvgFrame>
  );
}

function GitBranch({ className }: GlyphProps): JSX.Element {
  return (
    <SvgFrame className={className}>
      <path d="M15 6a9 9 0 0 0-9 9V3" />
      <circle cx="18" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
    </SvgFrame>
  );
}

function Layers({ className }: GlyphProps): JSX.Element {
  return (
    <SvgFrame className={className}>
      <path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z" />
      <path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12" />
      <path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17" />
    </SvgFrame>
  );
}

function Link2({ className }: GlyphProps): JSX.Element {
  return (
    <SvgFrame className={className}>
      <path d="M9 17H7A5 5 0 0 1 7 7h2" />
      <path d="M15 7h2a5 5 0 1 1 0 10h-2" />
      <line x1="8" x2="16" y1="12" y2="12" />
    </SvgFrame>
  );
}

function LoaderCircle({ className }: GlyphProps): JSX.Element {
  return (
    <SvgFrame className={className}>
      <path d="M21 12a9 9 0 1 1-6.219-8.56" />
    </SvgFrame>
  );
}

function Lock({ className }: GlyphProps): JSX.Element {
  return (
    <SvgFrame className={className}>
      <rect height="11" rx="2" ry="2" width="18" x="3" y="11" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </SvgFrame>
  );
}

function LogIn({ className }: GlyphProps): JSX.Element {
  return (
    <SvgFrame className={className}>
      <path d="m10 17 5-5-5-5" />
      <path d="M15 12H3" />
      <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
    </SvgFrame>
  );
}

function LogOut({ className }: GlyphProps): JSX.Element {
  return (
    <SvgFrame className={className}>
      <path d="m16 17 5-5-5-5" />
      <path d="M21 12H9" />
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
    </SvgFrame>
  );
}

function Play({ className }: GlyphProps): JSX.Element {
  return (
    <SvgFrame className={className}>
      <path d="M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z" />
    </SvgFrame>
  );
}

function Plus({ className }: GlyphProps): JSX.Element {
  return (
    <SvgFrame className={className}>
      <path d="M5 12h14" />
      <path d="M12 5v14" />
    </SvgFrame>
  );
}

function RotateCcw({ className }: GlyphProps): JSX.Element {
  return (
    <SvgFrame className={className}>
      <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
    </SvgFrame>
  );
}

function Send({ className }: GlyphProps): JSX.Element {
  return (
    <SvgFrame className={className}>
      <path d="M10.03 15.76a3 3 0 0 0-1.8-1.8l-5.71-2.08a1 1 0 0 1 .1-1.8l17-7a1 1 0 0 1 1.3 1.3l-7 17a1 1 0 0 1-1.86-.04z" />
      <path d="M20.7 3.3 9.34 14.66" />
    </SvgFrame>
  );
}

function Sparkles({ className }: GlyphProps): JSX.Element {
  return (
    <SvgFrame className={className}>
      <path d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z" />
      <path d="M20 2v4" />
      <path d="M22 4h-4" />
      <circle cx="4" cy="20" r="2" />
    </SvgFrame>
  );
}

function Square({ className }: GlyphProps): JSX.Element {
  return (
    <SvgFrame className={className}>
      <rect height="18" rx="2" width="18" x="3" y="3" />
    </SvgFrame>
  );
}

function Trash2({ className }: GlyphProps): JSX.Element {
  return (
    <SvgFrame className={className}>
      <path d="M10 11v6" />
      <path d="M14 11v6" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <path d="M3 6h18" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    </SvgFrame>
  );
}

function UserMinus({ className }: GlyphProps): JSX.Element {
  return (
    <SvgFrame className={className}>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <line x1="22" x2="16" y1="11" y2="11" />
    </SvgFrame>
  );
}

export {
  Bot,
  ChatBubbleIcon,
  ChatReplyIcon,
  Check,
  CheckCircle2,
  CircleX,
  Clock,
  CloseIcon,
  CornerDownRight,
  GitBranch,
  Layers,
  Link2,
  LoaderCircle,
  Lock,
  LogIn,
  LogOut,
  Play,
  Plus,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Trash2,
  UserMinus,
};
