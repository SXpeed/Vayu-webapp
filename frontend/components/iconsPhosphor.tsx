// Previous icon pack, kept for a one-line revert (components/icons.tsx): Phosphor (phosphor-icons.com, MIT), under the Lucide names the views
// already import, so changing the pack again means changing this file only.
// Sizes default to 24 like Lucide (Phosphor's own default is 1em); stroke/fill props pick a weight.
import type { ComponentProps } from 'react';
import {
    AddressBookIcon as PhAddressBook, ArchiveIcon as PhArchive, ArrowBendUpLeftIcon as PhArrowBendUpLeft,
    ArrowBendUpRightIcon as PhArrowBendUpRight, ArrowClockwiseIcon as PhArrowClockwise,
    ArrowCounterClockwiseIcon as PhArrowCounterClockwise, ArrowLeftIcon as PhArrowLeft,
    ArrowRightIcon as PhArrowRight, ArrowSquareOutIcon as PhArrowSquareOut, ArrowUUpLeftIcon as PhArrowUUpLeft,
    ArrowUpIcon as PhArrowUp, ArrowUpRightIcon as PhArrowUpRight, ArrowsLeftRightIcon as PhArrowsLeftRight,
    AtIcon as PhAt, BellIcon as PhBell, BellRingingIcon as PhBellRinging, BellSlashIcon as PhBellSlash,
    BookOpenIcon as PhBookOpen, BookmarkSimpleIcon as PhBookmarkSimple, BooksIcon as PhBooks,
    BuildingsIcon as PhBuildings, CalculatorIcon as PhCalculator, CalendarBlankIcon as PhCalendarBlank,
    CalendarCheckIcon as PhCalendarCheck, CalendarDotsIcon as PhCalendarDots, CameraIcon as PhCamera,
    CaretDownIcon as PhCaretDown, CaretLeftIcon as PhCaretLeft, CaretRightIcon as PhCaretRight,
    CertificateIcon as PhCertificate, ChartBarIcon as PhChartBar, ChatCenteredTextIcon as PhChatCenteredText,
    ChatCircleIcon as PhChatCircle, ChatsCircleIcon as PhChatsCircle, CheckIcon as PhCheck,
    CheckCircleIcon as PhCheckCircle, CheckSquareIcon as PhCheckSquare, ChecksIcon as PhChecks,
    CircleDashedIcon as PhCircleDashed, CircleHalfIcon as PhCircleHalf, CircleNotchIcon as PhCircleNotch,
    ClipboardTextIcon as PhClipboardText, ClockIcon as PhClock, ClockCounterClockwiseIcon as PhClockCounterClockwise,
    ClockUserIcon as PhClockUser, CloudArrowDownIcon as PhCloudArrowDown, CloudCheckIcon as PhCloudCheck,
    CloudSlashIcon as PhCloudSlash, CodeIcon as PhCode, CopyIcon as PhCopy, CopySimpleIcon as PhCopySimple,
    CreditCardIcon as PhCreditCard, CrosshairIcon as PhCrosshair, CubeIcon as PhCube, CurrencyInrIcon as PhCurrencyInr,
    CursorClickIcon as PhCursorClick, DatabaseIcon as PhDatabase, DeviceMobileIcon as PhDeviceMobile,
    DeviceTabletIcon as PhDeviceTablet, DotsThreeIcon as PhDotsThree, DotsThreeVerticalIcon as PhDotsThreeVertical,
    DownloadSimpleIcon as PhDownloadSimple, EnvelopeIcon as PhEnvelope, EnvelopeOpenIcon as PhEnvelopeOpen,
    EnvelopeSimpleIcon as PhEnvelopeSimple, EnvelopeSimpleOpenIcon as PhEnvelopeSimpleOpen, EyeIcon as PhEye,
    EyeSlashIcon as PhEyeSlash, FileArrowDownIcon as PhFileArrowDown, FileArrowUpIcon as PhFileArrowUp,
    FileMinusIcon as PhFileMinus, FilePlusIcon as PhFilePlus, FileTextIcon as PhFileText, FilmSlateIcon as PhFilmSlate,
    FlaskIcon as PhFlask, FolderIcon as PhFolder, FolderOpenIcon as PhFolderOpen, GaugeIcon as PhGauge, GearIcon as PhGear,
    GearSixIcon as PhGearSix, GlobeIcon as PhGlobe, HandCoinsIcon as PhHandCoins, HeadphonesIcon as PhHeadphones,
    HeartIcon as PhHeart, HourglassIcon as PhHourglass, HouseIcon as PhHouse, ImageIcon as PhImage,
    ImageBrokenIcon as PhImageBroken, ImageSquareIcon as PhImageSquare, ImagesIcon as PhImages, InfoIcon as PhInfo,
    InvoiceIcon as PhInvoice, KeyIcon as PhKey, KeyboardIcon as PhKeyboard, LeafIcon as PhLeaf, LinkIcon as PhLink,
    LinkSimpleIcon as PhLinkSimple, ListIcon as PhList, ListChecksIcon as PhListChecks, LockIcon as PhLock,
    MagnifyingGlassIcon as PhMagnifyingGlass, MagnifyingGlassMinusIcon as PhMagnifyingGlassMinus,
    MagnifyingGlassPlusIcon as PhMagnifyingGlassPlus, MapPinIcon as PhMapPin, MegaphoneIcon as PhMegaphone,
    MicrophoneIcon as PhMicrophone, MonitorIcon as PhMonitor, MoonIcon as PhMoon, NoteIcon as PhNote,
    NotebookIcon as PhNotebook, PackageIcon as PhPackage, PaletteIcon as PhPalette,
    PaperPlaneRightIcon as PhPaperPlaneRight, PaperclipIcon as PhPaperclip, PauseIcon as PhPause, PenIcon as PhPen,
    PencilSimpleIcon as PhPencilSimple, PhoneIcon as PhPhone, PlayIcon as PhPlay, PlugIcon as PhPlug, PlusIcon as PhPlus,
    PowerIcon as PhPower, PrinterIcon as PhPrinter, ProhibitIcon as PhProhibit, ProhibitInsetIcon as PhProhibitInset,
    PulseIcon as PhPulse, PushPinIcon as PhPushPin, ReceiptIcon as PhReceipt, RepeatIcon as PhRepeat,
    SealCheckIcon as PhSealCheck, SealPercentIcon as PhSealPercent, ShareNetworkIcon as PhShareNetwork,
    ShieldCheckIcon as PhShieldCheck, ShieldWarningIcon as PhShieldWarning, SidebarSimpleIcon as PhSidebarSimple,
    SignInIcon as PhSignIn, SignOutIcon as PhSignOut, SlidersHorizontalIcon as PhSlidersHorizontal,
    SmileyIcon as PhSmiley, SparkleIcon as PhSparkle, SquareIcon as PhSquare, SquaresFourIcon as PhSquaresFour,
    StackIcon as PhStack, StackSimpleIcon as PhStackSimple, StarIcon as PhStar, StorefrontIcon as PhStorefront,
    SunIcon as PhSun, TableIcon as PhTable, TagIcon as PhTag, TagSimpleIcon as PhTagSimple, TextAlignLeftIcon as PhTextAlignLeft,
    TextBIcon as PhTextB, TextHIcon as PhTextH, TextItalicIcon as PhTextItalic,
    TextStrikethroughIcon as PhTextStrikethrough, TextTIcon as PhTextT, ThumbsUpIcon as PhThumbsUp, TimerIcon as PhTimer,
    TranslateIcon as PhTranslate, TrashIcon as PhTrash, TrayIcon as PhTray, TrendUpIcon as PhTrendUp, TruckIcon as PhTruck,
    UploadSimpleIcon as PhUploadSimple, UserIcon as PhUser, UserCheckIcon as PhUserCheck, UserCircleIcon as PhUserCircle,
    UserMinusIcon as PhUserMinus, UserPlusIcon as PhUserPlus, UsersIcon as PhUsers, VideoCameraIcon as PhVideoCamera,
    WarningIcon as PhWarning, WarningCircleIcon as PhWarningCircle, WaveformIcon as PhWaveform, WindIcon as PhWind,
    WrenchIcon as PhWrench, XIcon as PhX, XCircleIcon as PhXCircle,
    type Icon as PhosphorIcon, type IconWeight,
} from '@phosphor-icons/react';
import { iconWeight } from './iconWeight';
import { brandMarks } from './brandMarks';

/* ── Revert switches (2026-12-21) ────────────────────────────────────────
 * SOLID_ICONS: every icon in Phosphor's solid (fill) weight, like brand logos.
 *   false = back to the outline icons (weights picked from the old stroke widths).
 * Brand logos: BRAND_LOGOS in brandMarks.tsx. */
export const SOLID_ICONS = true;

export type IconProps = ComponentProps<PhosphorIcon> & { strokeWidth?: number | string };

// An explicit weight (the nav's outline-when-idle, fill-when-current) always wins.
// Line glyphs (×, +, ✓, arrows, carets) are `bold` when solid: their fill weight boxes them in a square or turns them into triangles.
const wrap = (Ph: PhosphorIcon, solid: IconWeight = 'fill') => ({ strokeWidth, fill, weight, size = 24, ...rest }: IconProps) => (
    <Ph size={size} weight={weight ?? (SOLID_ICONS ? solid : iconWeight(strokeWidth, fill))} aria-hidden={rest['aria-label'] ? undefined : true} {...rest} />
);

export const Activity = wrap(PhPulse);
export const AlertCircle = wrap(PhWarningCircle);
export const AlertTriangle = wrap(PhWarning);
export const AlignLeft = wrap(PhTextAlignLeft, 'bold');
export const Archive = wrap(PhArchive);
export const ArrowLeft = wrap(PhArrowLeft, 'bold');
export const ArrowLeftRight = wrap(PhArrowsLeftRight, 'bold');
export const ArrowRight = wrap(PhArrowRight, 'bold');
export const ArrowRightLeft = wrap(PhArrowsLeftRight, 'bold');
export const ArrowUp = wrap(PhArrowUp, 'bold');
export const ArrowUpRight = wrap(PhArrowUpRight, 'bold');
export const AtSign = wrap(PhAt);
export const AudioLines = wrap(PhWaveform);
export const BadgePercent = wrap(PhSealPercent);
export const Ban = wrap(PhProhibit);
export const BarChart3 = wrap(PhChartBar);
export const Bell = wrap(PhBell);
export const BellOff = wrap(PhBellSlash);
export const BellRing = wrap(PhBellRinging);
export const Bold = wrap(PhTextB, 'bold');
export const BookOpen = wrap(PhBookOpen);
export const Bookmark = wrap(PhBookmarkSimple);
export const Box = wrap(PhCube);
export const Boxes = wrap(PhStackSimple);
export const Building2 = wrap(PhBuildings);
export const Calculator = wrap(PhCalculator);
export const CalendarCheck = wrap(PhCalendarCheck);
export const CalendarClock = wrap(PhClockUser);
export const CalendarDays = wrap(PhCalendarDots);
export const CalendarRange = wrap(PhCalendarBlank);
export const Camera = wrap(PhCamera);
export const Check = wrap(PhCheck, 'bold');
export const CheckCheck = wrap(PhChecks, 'bold');
export const CheckCircle2 = wrap(PhCheckCircle);
export const CheckSquare = wrap(PhCheckSquare);
export const ChevronDown = wrap(PhCaretDown, 'bold');
export const ChevronLeft = wrap(PhCaretLeft, 'bold');
export const ChevronRight = wrap(PhCaretRight, 'bold');
export const CircleDashed = wrap(PhCircleDashed);
export const Clapperboard = wrap(PhFilmSlate);
export const ClipboardList = wrap(PhClipboardText);
export const Clock = wrap(PhClock);
export const CloudCheck = wrap(PhCloudCheck);
export const CloudDownload = wrap(PhCloudArrowDown);
export const CloudOff = wrap(PhCloudSlash);
export const Code = wrap(PhCode);
export const Contact = wrap(PhAddressBook);
export const Contrast = wrap(PhCircleHalf);
export const Copy = wrap(PhCopy);
export const CopyPlus = wrap(PhCopySimple);
export const CreditCard = wrap(PhCreditCard);
export const Crosshair = wrap(PhCrosshair);
export const Database = wrap(PhDatabase);
export const Download = wrap(PhDownloadSimple);
export const Edit2 = wrap(PhPencilSimple);
export const ExternalLink = wrap(PhArrowSquareOut, 'bold');
export const Eye = wrap(PhEye);
export const EyeOff = wrap(PhEyeSlash);
export const FileCheck2 = wrap(PhCertificate);
export const FileDown = wrap(PhFileArrowDown);
export const FileMinus = wrap(PhFileMinus);
export const FilePlus = wrap(PhFilePlus);
export const FileText = wrap(PhFileText);
export const FileUp = wrap(PhFileArrowUp);
export const FlaskConical = wrap(PhFlask);
export const Folder = wrap(PhFolder);
export const FolderOpen = wrap(PhFolderOpen);
export const Forward = wrap(PhArrowBendUpRight, 'bold');
export const Gauge = wrap(PhGauge);
export const Globe = wrap(PhGlobe);
export const HandCoins = wrap(PhHandCoins);
export const Heading = wrap(PhTextH, 'bold');
export const Headphones = wrap(PhHeadphones);
export const Heart = wrap(PhHeart);
export const History = wrap(PhClockCounterClockwise);
export const Home = wrap(PhHouse);
export const Hourglass = wrap(PhHourglass);
export const Image = wrap(PhImage);
export const ImageOff = wrap(PhImageBroken);
export const ImagePlus = wrap(PhImageSquare);
export const ImageUp = wrap(PhUploadSimple);
export const Images = wrap(PhImages);
export const Inbox = wrap(PhTray);
export const IndianRupee = wrap(PhCurrencyInr);
export const Info = wrap(PhInfo);
export const Italic = wrap(PhTextItalic, 'bold');
export const KeyRound = wrap(PhKey);
export const Keyboard = wrap(PhKeyboard);
export const Languages = wrap(PhTranslate);
export const Layers = wrap(PhStack);
export const LayoutDashboard = wrap(PhSquaresFour);
export const Leaf = wrap(PhLeaf);
export const Library = wrap(PhBooks);
export const Link = wrap(PhLink, 'bold');
export const Link2 = wrap(PhLinkSimple, 'bold');
export const List = wrap(PhList, 'bold');
export const ListChecks = wrap(PhListChecks);
export const ListTodo = wrap(PhListChecks);
export const Loader2 = wrap(PhCircleNotch, 'bold');
export const Lock = wrap(PhLock);
export const LogIn = wrap(PhSignIn);
export const LogOut = wrap(PhSignOut);
export const Mail = wrap(PhEnvelope);
export const MailOpen = wrap(PhEnvelopeOpen);
export const MailPlus = wrap(PhEnvelopeSimple);
export const MailWarning = wrap(PhEnvelopeSimpleOpen);
export const MapPin = wrap(PhMapPin);
export const Megaphone = wrap(PhMegaphone);
export const Menu = wrap(PhList, 'bold');
export const MessageCircle = wrap(PhChatCircle);
export const MessageSquare = wrap(PhChatCenteredText);
export const MessagesSquare = wrap(PhChatsCircle);
export const Mic = wrap(PhMicrophone);
export const Monitor = wrap(PhMonitor);
export const Moon = wrap(PhMoon);
export const MoreHorizontal = wrap(PhDotsThree);
export const MoreVertical = wrap(PhDotsThreeVertical);
export const MousePointerClick = wrap(PhCursorClick);
export const NotebookText = wrap(PhNotebook);
export const Package = wrap(PhPackage);
export const PackageCheck = wrap(PhSealCheck);
export const PackageX = wrap(PhProhibitInset);
export const Palette = wrap(PhPalette);
export const PanelLeftClose = wrap(PhSidebarSimple);
export const PanelLeftOpen = wrap(PhSidebarSimple);
export const Paperclip = wrap(PhPaperclip);
export const Pause = wrap(PhPause);
export const PenLine = wrap(PhPen);
export const Pencil = wrap(PhPencilSimple);
export const Phone = wrap(PhPhone);
export const Pin = wrap(PhPushPin);
export const Play = wrap(PhPlay);
export const PlugZap = wrap(PhPlug);
export const Plus = wrap(PhPlus, 'bold');
export const Power = wrap(PhPower);
export const Printer = wrap(PhPrinter);
export const Receipt = wrap(PhReceipt);
export const ReceiptText = wrap(PhInvoice);
export const RefreshCw = wrap(PhArrowClockwise, 'bold');
export const Repeat = wrap(PhRepeat);
export const Reply = wrap(PhArrowBendUpLeft, 'bold');
export const RotateCcw = wrap(PhArrowCounterClockwise, 'bold');
export const Search = wrap(PhMagnifyingGlass);
export const Send = wrap(PhPaperPlaneRight);
export const Settings = wrap(PhGear);
export const Settings2 = wrap(PhGearSix);
export const Share2 = wrap(PhShareNetwork);
export const ShieldAlert = wrap(PhShieldWarning);
export const ShieldCheck = wrap(PhShieldCheck);
export const SlidersHorizontal = wrap(PhSlidersHorizontal);
export const Smartphone = wrap(PhDeviceMobile);
export const SmilePlus = wrap(PhSmiley);
export const Sparkles = wrap(PhSparkle);
export const Square = wrap(PhSquare);
export const Star = wrap(PhStar);
export const StickyNote = wrap(PhNote);
export const Store = wrap(PhStorefront);
export const Strikethrough = wrap(PhTextStrikethrough, 'bold');
export const Sun = wrap(PhSun);
export const Table = wrap(PhTable);
export const Tablet = wrap(PhDeviceTablet);
export const Tag = wrap(PhTag);
export const Tags = wrap(PhTagSimple);
export const ThumbsUp = wrap(PhThumbsUp);
export const Timer = wrap(PhTimer);
export const Trash2 = wrap(PhTrash);
export const TrendingUp = wrap(PhTrendUp);
export const TriangleAlert = wrap(PhWarning);
export const Truck = wrap(PhTruck);
export const Type = wrap(PhTextT, 'bold');
export const Unchecked = wrap(PhSquare, 'regular');
export const Undo2 = wrap(PhArrowUUpLeft, 'bold');
export const Upload = wrap(PhUploadSimple);
export const User = wrap(PhUser);
export const UserCheck = wrap(PhUserCheck);
export const UserPlus = wrap(PhUserPlus);
export const UserRound = wrap(PhUserCircle);
export const UserX = wrap(PhUserMinus);
export const Users = wrap(PhUsers);
export const Video = wrap(PhVideoCamera);
export const Wind = wrap(PhWind);
export const Wrench = wrap(PhWrench);
export const X = wrap(PhX, 'bold');
export const XCircle = wrap(PhXCircle);
export const ZoomIn = wrap(PhMagnifyingGlassPlus, 'bold');
export const ZoomOut = wrap(PhMagnifyingGlassMinus, 'bold');

export { BRAND_LOGOS } from './brandMarks';
export const { WhatsAppLogo, RazorpayLogo } = brandMarks(MessageCircle, CreditCard);
