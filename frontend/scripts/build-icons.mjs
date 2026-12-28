// Writes components/iconsFluent.generated.ts: the app's icons from Microsoft's Fluent
// UI System Icons (@fluentui/svg-icons, MIT, a dev dependency). Each icon gets its
// full-colour drawing where Fluent has one (else the solid one) and the outline one
// (idle tabs). Add or change an icon here, then run:  npm run icons
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const frontend = fileURLToPath(new URL('..', import.meta.url));
const dir = `${frontend}node_modules/@fluentui/svg-icons/icons/`;

// App name (the Lucide names the views import) → Fluent icon name.
const MAP = {
    Activity: 'pulse', AlertCircle: 'error_circle', AlertTriangle: 'warning', AlignLeft: 'text_align_left',
    Archive: 'archive', ArrowLeft: 'arrow_left', ArrowLeftRight: 'arrow_swap', ArrowRight: 'arrow_right',
    ArrowRightLeft: 'arrow_swap', ArrowUp: 'arrow_up', ArrowUpRight: 'arrow_up_right', AtSign: 'mention',
    AudioLines: 'sound_wave_circle', BadgePercent: 'tag_percent', Ban: 'prohibited', BarChart3: 'data_bar_vertical_ascending',
    Bell: 'alert', BellOff: 'alert_off', BellRing: 'alert_badge', Bold: 'text_bold',
    BookOpen: 'book_open', Bookmark: 'bookmark', Box: 'cube', Boxes: 'box_multiple',
    Building2: 'building', Calculator: 'calculator', CalendarCheck: 'calendar_checkmark', CalendarClock: 'calendar_clock',
    CalendarDays: 'calendar', CalendarRange: 'calendar_week_numbers', Camera: 'camera', Check: 'checkmark',
    CheckCheck: 'checkmark_starburst', CheckCircle2: 'checkmark_circle', CheckSquare: 'checkbox_checked', ChevronDown: 'chevron_down',
    ChevronLeft: 'chevron_left', ChevronRight: 'chevron_right', CircleDashed: 'circle_hint', Clapperboard: 'movies_and_tv',
    ClipboardList: 'clipboard_task', Clock: 'clock', CloudCheck: 'cloud_checkmark', CloudDownload: 'cloud_arrow_down',
    CloudOff: 'cloud_dismiss', Code: 'code', Contact: 'contact_card', Contrast: 'dark_theme',
    Copy: 'copy', CopyPlus: 'copy_add', CreditCard: 'wallet_credit_card', Crosshair: 'target',
    Database: 'database', Download: 'arrow_download', Edit2: 'edit', ExternalLink: 'open',
    Eye: 'eye', EyeOff: 'eye_off', FileCheck2: 'document_checkmark', FileDown: 'document_arrow_down',
    FileMinus: 'document_dismiss', FilePlus: 'document_add', FileText: 'document_text', FileUp: 'document_arrow_up',
    FlaskConical: 'beaker', Folder: 'folder', FolderOpen: 'folder_open', Forward: 'arrow_forward',
    Gauge: 'gauge', Globe: 'globe', HandCoins: 'money_hand', Heading: 'text_header_1',
    Headphones: 'headphones', Heart: 'heart', History: 'history', Home: 'home',
    Hourglass: 'hourglass', Image: 'image', ImageOff: 'image_off', ImagePlus: 'image_add',
    ImageUp: 'arrow_upload', Images: 'image_multiple', Inbox: 'mail_inbox', IndianRupee: 'currency_dollar_rupee',
    Info: 'info', Italic: 'text_italic', KeyRound: 'key', Keyboard: 'keyboard',
    Languages: 'translate', Layers: 'layer', LayoutDashboard: 'board', Leaf: 'leaf_one',
    Library: 'library', Link: 'link', Link2: 'link_multiple', List: 'text_bullet_list_ltr',
    ListChecks: 'task_list_ltr', ListTodo: 'task_list_square_ltr', Loader2: 'arrow_clockwise_dashes', Lock: 'lock_closed',
    LogIn: 'door_arrow_left', LogOut: 'sign_out', Mail: 'mail', MailOpen: 'mail_read',
    MailPlus: 'mail_add', MailWarning: 'mail_alert', MapPin: 'location', Megaphone: 'megaphone_loud',
    Menu: 'navigation', MessageCircle: 'chat', MessageSquare: 'comment', MessagesSquare: 'chat_multiple',
    Mic: 'mic', Monitor: 'desktop', Moon: 'weather_moon', MoreHorizontal: 'more_horizontal',
    MoreVertical: 'more_vertical', MousePointerClick: 'cursor_click', NotebookText: 'notebook', Package: 'box',
    PackageCheck: 'box_checkmark', PackageX: 'box_dismiss', Palette: 'color', PanelLeftClose: 'panel_left_contract',
    PanelLeftOpen: 'panel_left_expand', Paperclip: 'attach', Pause: 'pause', PenLine: 'pen',
    Pencil: 'edit', Phone: 'call', Pin: 'pin', Play: 'play',
    PlugZap: 'plug_connected', Plus: 'add', Power: 'power', Printer: 'print',
    Receipt: 'receipt', ReceiptText: 'receipt', RefreshCw: 'arrow_sync', Repeat: 'arrow_repeat_all',
    Reply: 'arrow_reply', RotateCcw: 'arrow_counterclockwise', Search: 'search', Send: 'send',
    Settings: 'settings', Settings2: 'options', Share2: 'share_android', ShieldAlert: 'shield_error',
    ShieldCheck: 'shield_checkmark', SlidersHorizontal: 'options', Smartphone: 'phone', SmilePlus: 'emoji_add',
    Sparkles: 'sparkle', Square: 'stop', Star: 'star', StickyNote: 'note',
    Store: 'building_retail', Strikethrough: 'text_strikethrough', Sun: 'weather_sunny', Table: 'table', Tablet: 'tablet',
    Tag: 'tag', Tags: 'tag_multiple', ThumbsUp: 'thumb_like', Timer: 'timer',
    Trash2: 'delete', TrendingUp: 'arrow_trending', TriangleAlert: 'warning', Truck: 'vehicle_truck_profile',
    Type: 'text_font', Unchecked: 'checkbox_unchecked', Undo2: 'arrow_undo', Upload: 'arrow_upload', User: 'person',
    UserCheck: 'person_available', UserPlus: 'person_add', UserRound: 'person_circle', UserX: 'person_delete',
    Users: 'people', Video: 'video', Wind: 'weather_squalls', Wrench: 'wrench',
    X: 'dismiss', XCircle: 'dismiss_circle', ZoomIn: 'zoom_in', ZoomOut: 'zoom_out',
};

// Outline drawings only for icons shown idle-then-current (the phone dock, components/BottomNav.tsx); the rest would be dead weight.
const LINE = new Set(['Home', 'Image', 'Library', 'MessageCircle', 'Inbox']);

// The drawing inside <svg>…</svg>; solid and outline icons paint in the text colour.
const inner = (file) => readFileSync(dir + file, 'utf8').replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');

const missing = [];
const out = {};
for (const [app, fl] of Object.entries(MAP)) {
    const color = `${fl}_24_color.svg`, filled = `${fl}_24_filled.svg`, regular = `${fl}_24_regular.svg`;
    if (!existsSync(dir + filled) || !existsSync(dir + regular)) { missing.push(`${app} → ${fl}`); continue; }
    out[app] = { solid: inner(existsSync(dir + color) ? color : filled), color: existsSync(dir + color) };
    if (LINE.has(app)) out[app].line = inner(regular);
}
if (missing.length) { console.error('No such Fluent icon (24px filled + regular):\n  ' + missing.join('\n  ')); process.exit(1); }

const lineOf = (v) => (v.line ? ', line: ' + JSON.stringify(v.line) : '');
const body = Object.entries(out).map(([k, v]) => `export const ${k} = make({ color: ${v.color}, solid: ${JSON.stringify(v.solid)}${lineOf(v)} });`).join('\n');
writeFileSync(`${frontend}components/iconsFluent.generated.ts`,
    `// Generated by scripts/build-icons.mjs from @fluentui/svg-icons (MIT). Do not edit: run npm run icons.\n` +
    `import { make } from './fluentIcon';\n\n${body}\n`);
const colour = Object.values(out).filter(v => v.color).length;
console.log(`${Object.keys(out).length} icons (${colour} in full colour, the rest solid)`);
