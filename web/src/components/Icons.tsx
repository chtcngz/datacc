import { useId, type SVGProps } from 'react';

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function baseProps(size: number, props: IconProps): SVGProps<SVGSVGElement> {
  const { size: _s, ...rest } = props;
  return {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.4,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
    ...rest,
  };
}

export function DatabaseIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <ellipse cx="8" cy="3.5" rx="5.5" ry="2" />
      <path d="M2.5 3.5v9c0 1.1 2.46 2 5.5 2s5.5-.9 5.5-2v-9" />
      <path d="M2.5 8c0 1.1 2.46 2 5.5 2s5.5-.9 5.5-2" />
    </svg>
  );
}

export function SchemaIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.5 1.5h4.5A1.5 1.5 0 0 1 14 6v6a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12V4.5Z" />
    </svg>
  );
}

export function TableIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="2" y="2.5" width="12" height="11" rx="1.2" />
      <path d="M2 6h12M6 6v7.5" />
    </svg>
  );
}

export function ViewIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" />
      <circle cx="8" cy="8" r="1.8" />
    </svg>
  );
}

export function ColumnIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="5" y="2.5" width="6" height="11" rx="1" />
      <path d="M5 6h6M5 9.5h6" />
    </svg>
  );
}

export function KeyIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <circle cx="5.2" cy="8" r="2.6" />
      <path d="M7.8 8H14M11.5 8v2.2M13.5 8v1.6" />
    </svg>
  );
}

export function FunctionIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M10.5 3.5c-1.4 0-2 .8-2.2 2L7.2 12c-.2 1-.7 1.5-1.7 1.5M5.2 7.5h4.8" />
    </svg>
  );
}

export function TriggerIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M9 2 4 9h4l-1 5 5-7H8l1-5Z" />
    </svg>
  );
}

export function PinIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M5.5 2.5h5M6.5 2.5v4L4.5 9h7l-2-2.5v-4M8 9v4.5" />
    </svg>
  );
}

export function IndexIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M3 4h10M3 8h7M3 12h4" />
      <path d="M11.5 9.5 13 11l2-2.5" />
    </svg>
  );
}

export function ChevronRightIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.25}>
      <path d="m5.5 3.5 4.5 4.5-4.5 4.5" />
    </svg>
  );
}

export function ChevronUpIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.25}>
      <path d="m3.5 10.5 4.5-4.5 4.5 4.5" />
    </svg>
  );
}

export function ChevronDownIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.25}>
      <path d="m3.5 5.5 4.5 4.5 4.5-4.5" />
    </svg>
  );
}

export function PlayIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} fill="currentColor" stroke="none">
      <path d="M4 2.8v10.4L13 8 4 2.8Z" />
    </svg>
  );
}

export function PlayOutlineIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.35}>
      <path d="M4.2 3.1v9.8L12.6 8 4.2 3.1Z" />
    </svg>
  );
}

export function ExplainPlanIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.25}>
      <rect x="2" y="2.2" width="4.4" height="3.2" rx="0.8" />
      <rect x="9.6" y="6.4" width="4.4" height="3.2" rx="0.8" />
      <rect x="9.6" y="10.8" width="4.4" height="3.2" rx="0.8" />
      <path d="M4.2 5.4V12.4H9.6M4.2 8H9.6" />
    </svg>
  );
}

export function StopIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} fill="currentColor" stroke="none">
      <rect x="3" y="3" width="10" height="10" rx="1.5" />
    </svg>
  );
}

export function PlusIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M8 3v10M3 8h10" />
    </svg>
  );
}

export function CloseIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

export function RefreshIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" />
      <path d="M13.5 2.5v3h-3" />
    </svg>
  );
}

export function SearchIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <circle cx="7" cy="7" r="4.2" />
      <path d="m10.2 10.2 3.3 3.3" />
    </svg>
  );
}

export function SunIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <circle cx="8" cy="8" r="2.8" />
      <path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1" />
    </svg>
  );
}

export function MoonIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M13 9.7A5.5 5.5 0 0 1 6.3 3a5.5 5.5 0 1 0 6.7 6.7Z" />
    </svg>
  );
}

export function ConsoleIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="m3 4.5 3.5 3.5L3 11.5M8 11.5h5" />
    </svg>
  );
}

export function CopyIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.2" />
      <path d="M3 10.5H2.8A1.3 1.3 0 0 1 1.5 9.2V2.8A1.3 1.3 0 0 1 2.8 1.5h6.4a1.3 1.3 0 0 1 1.3 1.3V3" />
    </svg>
  );
}

export function PasteIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="2.8" y="3" width="10.4" height="11.5" rx="1.2" />
      <path d="M5.8 4.5v-3h4.4v3z" />
    </svg>
  );
}

export function PowerIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M8 1.8v6" />
      <path d="M4.7 4.1a5.2 5.2 0 1 0 6.6 0" />
    </svg>
  );
}

export function LockIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="3" y="7" width="10" height="7" rx="1.5" />
      <path d="M5 7V5a3 3 0 0 1 6 0v2" />
    </svg>
  );
}

export function EditIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M11.4 2.6a1.4 1.4 0 0 1 2 2L5.5 12.5 2.5 13.5l1-3 7.9-7.9Z" />
    </svg>
  );
}

export function TrashIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M2.5 4h11M6 4V2.5h4V4M4.5 4l.6 9.5h5.8l.6-9.5" />
    </svg>
  );
}

export function UndoIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M3 6h6.5a3.5 3.5 0 0 1 0 7H7" />
      <path d="M5.5 3.5 3 6l2.5 2.5" />
    </svg>
  );
}

export function CheckIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="m3 8.5 3.2 3.2L13 4.8" />
    </svg>
  );
}

export function DownloadIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M8 2.5v7.5M5 7l3 3 3-3M2.5 12.5h11" />
    </svg>
  );
}

export function EyeIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" />
      <circle cx="8" cy="8" r="1.8" />
    </svg>
  );
}

/* Faz 2.5 DataGrip New UI icons */

export function PostgresLogoIcon({ size = 16, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.35}>
      <rect x="1.5" y="1.5" width="13" height="13" rx="3.2" fill="#3d86e0" stroke="none" />
      <ellipse cx="8" cy="5.1" rx="3.7" ry="1.4" stroke="#fff" />
      <path d="M4.3 5.1v5.8c0 .77 1.66 1.4 3.7 1.4s3.7-.63 3.7-1.4V5.1" stroke="#fff" />
      <path d="M4.3 8c0 .77 1.66 1.4 3.7 1.4s3.7-.63 3.7-1.4" stroke="#fff" />
    </svg>
  );
}

export function TypeNumericIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.5}>
      <path d="M3.2 6h9.6M3.2 10h9.6M6.4 2.8 5.2 13.2M10.8 2.8 9.6 13.2" />
    </svg>
  );
}

export function TypeTextIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.6}>
      <path d="M3.2 3.8h9.6M8 3.8v8.8M5.8 12.6h4.4" />
    </svg>
  );
}

export function TypeJsonIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.45}>
      <path d="M5.6 3c-1.1 0-1.6.6-1.6 1.6v1.8c0 .8-.5 1.3-1.2 1.6.7.3 1.2.8 1.2 1.6v1.8c0 1 .5 1.6 1.6 1.6" />
      <path d="M10.4 3c1.1 0 1.6.6 1.6 1.6v1.8c0 .8.5 1.3 1.2 1.6-.7.3-1.2.8-1.2 1.6v1.8c0 1-.5 1.6-1.6 1.6" />
    </svg>
  );
}

export function TypeArrayIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.5}>
      <path d="M5.8 3H3.4v10h2.4M10.2 3h2.4v10h-2.4" />
    </svg>
  );
}

export function TypeDateIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.4}>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 4.8v3.4l2.3 1.4" />
    </svg>
  );
}

export function TypeBoolIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.4}>
      <rect x="2.5" y="2.5" width="11" height="11" rx="2.2" />
      <path d="m5.2 8.2 1.9 1.9 3.7-4" />
    </svg>
  );
}

export function TypeBinaryIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.4}>
      <rect x="2.8" y="3.5" width="4.2" height="9" rx="1.8" />
      <path d="M10.8 4.5 12.2 3.5v9M10.4 12.5h3.2" />
    </svg>
  );
}

export function TypeUuidIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.45}>
      <path d="M3.5 4.2v7.6M6.8 4.2h2.1a3.2 3.2 0 0 1 0 7.6H6.8V4.2Z" />
    </svg>
  );
}

export function SidebarToggleIcon({ size = 15, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="2" y="2.5" width="12" height="11" rx="1.8" />
      <path d="M6 2.5v11" />
    </svg>
  );
}

export function SidebarRightIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="2" y="2.5" width="12" height="11" rx="1.8" />
      <path d="M10 2.5v11" />
    </svg>
  );
}

export function FormatSqlIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M2.5 4h11M4.5 8h9M4.5 12h6.5" />
    </svg>
  );
}

export function FilterIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M2 3.2h12L9.4 8.6v3.7l-2.8 1.2V8.6L2 3.2Z" />
    </svg>
  );
}

export function SortAscIcon({ size = 11, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.5}>
      <path d="M8 12.5v-9M5 6.5l3-3 3 3" />
    </svg>
  );
}

export function SortDescIcon({ size = 11, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.5}>
      <path d="M8 3.5v9M5 9.5l3 3 3-3" />
    </svg>
  );
}

export function MoreVerticalIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} fill="currentColor" stroke="none">
      <circle cx="8" cy="3.5" r="1.2" />
      <circle cx="8" cy="8" r="1.2" />
      <circle cx="8" cy="12.5" r="1.2" />
    </svg>
  );
}

/* Faz 3 Redis icons */
export function RedisLogoIcon({ size = 16, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.2}>
      <rect x="1.5" y="1.5" width="13" height="13" rx="3.2" fill="#dc382c" stroke="none" />
      <polygon points="8,3.6 12.6,6 8,8.4 3.4,6" fill="#fff" stroke="none" />
      <polyline points="3.4,8.6 8,11 12.6,8.6" stroke="#fff" strokeWidth={1.3} fill="none" />
      <polyline points="3.4,11.1 8,13.1 12.6,11.1" stroke="#ffd2ce" strokeWidth={1.2} fill="none" />
    </svg>
  );
}

export function EyeOffIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M2 2l12 12" />
      <path d="M6.4 6.5A2.2 2.2 0 0 0 9.5 9.6" />
      <path d="M10.7 11.4A6.7 6.7 0 0 1 8 12c-4 0-6.5-4-6.5-4a12 12 0 0 1 2.4-2.8" />
      <path d="M6.7 4.1A6.8 6.8 0 0 1 8 4c4 0 6.5 4 6.5 4a12 12 0 0 1-1.5 2" />
    </svg>
  );
}

export function KafkaLogoIcon({ size = 16, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.3}>
      <rect x="1.5" y="1.5" width="13" height="13" rx="3.2" fill="#7c3aed" stroke="none" />
      <circle cx="5.6" cy="8" r="1.65" stroke="#fff" fill="#fff" />
      <circle cx="5.6" cy="3.8" r="1.05" stroke="#ddd6fe" fill="none" />
      <circle cx="5.6" cy="12.2" r="1.05" stroke="#ddd6fe" fill="none" />
      <circle cx="10.8" cy="5.4" r="1.05" stroke="#fff" fill="none" />
      <circle cx="10.8" cy="10.6" r="1.05" stroke="#fff" fill="none" />
      <path d="M5.6 4.9v1.45M5.6 9.65v1.45M7.15 7.25l2.7-1.35M7.15 8.75l2.7 1.35" stroke="#fff" strokeWidth={1.15} />
    </svg>
  );
}

export function NatsLogoIcon({ size = 16, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.25}>
      <rect x="1.5" y="1.5" width="13" height="13" rx="3.2" fill="#0284c7" stroke="none" />
      <path d="M3.6 4h8.8v6H8.8L6.6 12.1V10H3.6z" stroke="#fff" strokeWidth={1.15} fill="rgba(255,255,255,0.14)" />
      <path d="M6.1 8.4V5.5l3.8 2.9V5.5" stroke="#fff" strokeWidth={1.25} />
    </svg>
  );
}

export function HttpIcon({ size = 16, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.3}>
      <rect x="1.5" y="1.5" width="13" height="13" rx="3.2" fill="#059669" stroke="none" />
      <path d="M4 6h7.2M9.4 4.1 11.4 6l-2 1.9M12 10H4.8M6.6 8.1 4.6 10l2 1.9" stroke="#fff" strokeWidth={1.25} />
    </svg>
  );
}

export function TerminalIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="1.8" y="2.5" width="12.4" height="11" rx="1.6" />
      <path d="m4.5 6 2.2 2-2.2 2M8 10h3.5" />
    </svg>
  );
}

export function DataccLogoIcon({ size = 18, ...props }: IconProps) {
  const uid = useId().replace(/:/g, '');
  const bgId = `dcc-bg-${uid}`;
  const pgId = `dcc-pg-${uid}`;
  const rdId = `dcc-rd-${uid}`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      {...props}
    >
      <defs>
        <linearGradient id={bgId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#1f2530" />
          <stop offset="100%" stopColor="#0f141b" />
        </linearGradient>
        <linearGradient id={pgId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#69b7ff" />
          <stop offset="100%" stopColor="#2c6bed" />
        </linearGradient>
        <linearGradient id={rdId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#ff786e" />
          <stop offset="100%" stopColor="#d43126" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="15" fill={`url(#${bgId})`} stroke="rgba(255,255,255,0.16)" strokeWidth="2.2" />
      <path d="M13 24 L32 14 L51 24 L32 34 Z" fill={`url(#${pgId})`} />
      <path d="M13 24 L32 34 L32 39.5 L13 29.5 Z" fill="#1f4db3" />
      <path d="M51 24 L32 34 L32 39.5 L51 29.5 Z" fill="#3978f5" />
      <path d="M19 24 L32 17.2 L45 24" stroke="#c0e1ff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M13 38 L32 48 L51 38 L46.2 35.5 L32 43 L17.8 35.5 Z" fill={`url(#${rdId})`} />
      <path d="M13 38 L32 48 L32 52.5 L13 42.5 Z" fill="#a62219" />
      <path d="M51 38 L32 48 L32 52.5 L51 42.5 Z" fill="#e0493f" />
    </svg>
  );
}

export function ClockIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 4.8V8l2.2 1.6" />
    </svg>
  );
}

export function ActivityIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M1.5 8.5h3l2-5.5 3 10 2-4.5h3" />
    </svg>
  );
}

/* DataGrip 1:1 visual upgrade icons */

export function FolderIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M1.8 4.2A1.4 1.4 0 0 1 3.2 2.8h3.1l1.4 1.4h5.1a1.4 1.4 0 0 1 1.4 1.4v6.2a1.4 1.4 0 0 1-1.4 1.4H3.2a1.4 1.4 0 0 1-1.4-1.4V4.2Z" />
    </svg>
  );
}

export function SequenceIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.3}>
      <path d="M3 5.5h3M4.5 5.5v5M3 10.5h3" />
      <path d="M8.5 6.8a1.4 1.4 0 0 1 2.7.4c0 .8-.6 1.3-1.4 1.9L8.5 10.5H11.5" />
      <path d="M13.5 5v6" />
    </svg>
  );
}

export function SortBothIcon({ size = 11, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.4}>
      <path d="M5.5 6.5 8 4l2.5 2.5M5.5 9.5 8 12l2.5-2.5" />
    </svg>
  );
}

export function FirstPageIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.5}>
      <path d="M4 3.5v9M11.5 3.5 6.5 8l5 4.5" />
    </svg>
  );
}

export function PrevPageIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.5}>
      <path d="M10.5 3.5 5.5 8l5 4.5" />
    </svg>
  );
}

export function NextPageIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.5}>
      <path d="M5.5 3.5 10.5 8l-5 4.5" />
    </svg>
  );
}

export function LastPageIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.5}>
      <path d="M12 3.5v9M4.5 3.5 9.5 8l-5 4.5" />
    </svg>
  );
}

export function DockSwapIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M3 5.5h10M10.5 3 13 5.5 10.5 8" />
      <path d="M13 10.5H3M5.5 8 3 10.5 5.5 13" />
    </svg>
  );
}

export function TransposeIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="2" y="2.5" width="5" height="11" rx="1" />
      <rect x="9" y="2.5" width="5" height="4.5" rx="1" />
      <path d="M9.5 10.5h4.5M12 8.5l2 2-2 2" />
    </svg>
  );
}

export function RecordIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="2.5" y="2" width="11" height="12" rx="1" />
      <path d="M6.5 2v12M2.5 6h11M2.5 10h11" />
    </svg>
  );
}

export function DiagramIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="1.5" y="2" width="5.5" height="4.5" rx="1" />
      <rect x="9" y="9.5" width="5.5" height="4.5" rx="1" />
      <path d="M4.2 6.5v5.2H9" />
    </svg>
  );
}

export function ChartIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M2 2v12h12M5.5 11V8M8.5 11V4.5M11.5 11V6.5" />
    </svg>
  );
}

export function DuplicateIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="5" y="5" width="8.5" height="8.5" rx="1.2" />
      <path d="M3 10.5V3a1.2 1.2 0 0 1 1.2-1.2H11" />
      <path d="M9.25 7.4v3.7M7.4 9.25h3.7" />
    </svg>
  );
}

export function OrderByIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M2.5 4h9M2.5 8h6.5M2.5 12h4" />
      <path d="M12.5 7v5M10.8 10.3l1.7 1.7 1.7-1.7" />
    </svg>
  );
}

export function SubmitUpIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.6}>
      <path d="M8 12.5v-8M4.5 7.8 8 4.2l3.5 3.6M3.5 2.5h9" />
    </svg>
  );
}

export function MinusIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)} strokeWidth={1.6}>
      <path d="M3 8h10" />
    </svg>
  );
}

export function UploadIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M8 10.5V3M5 6l3-3 3 3M2.5 12.5h11" />
    </svg>
  );
}

export function AlertCircleIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 5.2v3.3M8 10.9h.01" />
    </svg>
  );
}

export function TableDataIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="2" y="2.5" width="12" height="11" rx="1.2" />
      <path d="M2 6h12M2 9.8h12M6 6v7.5M10 6v7.5" />
    </svg>
  );
}

export function SchemaObjectIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="2" y="2" width="4.5" height="3.5" rx="0.7" />
      <rect x="9.5" y="2" width="4.5" height="3.5" rx="0.7" />
      <rect x="5.8" y="10.5" width="4.5" height="3.5" rx="0.7" />
      <path d="M4.2 5.5v2.5h7.6V5.5M8 8v2.5" />
    </svg>
  );
}

export function SettingsGearIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <circle cx="8" cy="8" r="2.2" />
      <path d="M8 2.2v1.4M8 12.4v1.4M2.2 8h1.4M12.4 8h1.4M3.9 3.9l1 1M11.1 11.1l1 1M12.1 3.9l-1 1M4.9 11.1l-1 1" />
    </svg>
  );
}
