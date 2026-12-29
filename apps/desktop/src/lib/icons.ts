// The app's icons, one per meaning: import from here, never from lucide-react, so the same thing
// always has the same picture. Drawn at 16px, or 14px inside grid rows and headers, with the line
// weight set once in index.css. Menus, tabs and buttons with a word have none (docs/design/quiet).
export {
    // Things
    Database as DatabaseIcon,
    KeyRound as KeyIcon,
    Link2 as LinkIcon,
    // Actions that stand alone, without a word
    Search as SearchIcon,
    Plus as AddIcon,
    Minus as RemoveIcon,
    X as CloseIcon,
    RefreshCw as RefreshIcon,
    ListFilter as FilterIcon,
    Undo2 as UndoIcon,
    Ellipsis as MoreIcon,
    PanelLeft as SidebarIcon,
    PanelRight as InspectorIcon,
    Play as RunIcon,
    Eye as ShowIcon,
    EyeOff as HideIcon,
    Copy as CopyIcon,
    FileCode as SqlIcon,
    Pencil as EditIcon,
    Trash2 as DeleteIcon,
    CalendarDays as CalendarIcon,
    ArrowUp as SortUpIcon,
    ArrowDown as SortDownIcon,
    ArrowUpRight as FollowIcon,
    ChevronUp as PreviousMatchIcon,
    ChevronDown as NextMatchIcon,
    Unlink as UnlinkIcon,
    ListPlus as AddIndexIcon,
    CircleSlash as NullIcon,
    Sun as LightIcon,
    Moon as DarkIcon,
    Monitor as SystemIcon,
    // Parts of controls
    Check as CheckIcon,
    ChevronRight as ExpandIcon,
    ChevronLeft as PreviousIcon,
    ChevronDown as OpenIcon,
    ChevronsUpDown as ChooseIcon,
    // States
    CircleAlert as ProblemIcon,
    TriangleAlert as WarningIcon,
    Lock as LockedIcon,
    ChevronUp as CollapseIcon,
    Square as StopIcon,
    RotateCw as RestartIcon,
    Logs as LogsIcon,
    Plug as ConnectIcon,
    Eraser as EraseIcon,
    Circle as PendingIcon,
} from 'lucide-react';

// The sidebar's icons are QluePrint's own
export { TableIcon, ViewIcon, FunctionIcon, ProcedureIcon, HistoryIcon, ServersIcon, AuditIcon, SettingsIcon, type Icon } from './sidebar-icons';
