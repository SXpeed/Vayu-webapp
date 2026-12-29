// Icon pack: Lucide (lucide.dev, ISC): black and white line icons, one weight, in the text colour.
// A new icon: add its Lucide name here.
import { CreditCard, MessageCircle } from 'lucide-react';
import { brandMarks } from './brandMarks';

export {
    Activity, AlertCircle, AlertTriangle, AlignLeft, Archive, ArrowLeft, ArrowLeftRight, ArrowRight, ArrowRightLeft,
    ArrowUp, ArrowUpRight, AtSign, AudioLines, BadgePercent, Ban, BarChart3, Bell, BellOff, BellRing, Bold, BookOpen,
    Bookmark, Box, Boxes, Building2, Calculator, CalendarCheck, CalendarClock, CalendarDays, CalendarRange, Camera,
    Check, CheckCheck, CheckCircle2, CheckSquare, ChevronDown, ChevronLeft, ChevronRight, CircleDashed, Clapperboard,
    ClipboardList, Clock, CloudCheck, CloudDownload, CloudOff, Code, Contact, Contrast, Copy, CopyPlus, CreditCard,
    Crosshair, Database, Download, Edit2, ExternalLink, Eye, EyeOff, FileCheck2, FileDown, FileMinus, FilePlus,
    FileText, FileUp, FlaskConical, Folder, FolderOpen, Forward, Gauge, Globe, HandCoins, Heading, Headphones, Heart,
    History, Home, Hourglass, Image, ImageOff, ImagePlus, ImageUp, Images, Inbox, IndianRupee, Info, Italic, KeyRound,
    Keyboard, Languages, Layers, LayoutDashboard, Leaf, Library, Link, Link2, List, ListChecks, ListTodo, Loader2,
    Lock, LogIn, LogOut, Mail, MailOpen, MailPlus, MailWarning, MapPin, Megaphone, Menu, MessageCircle, MessageSquare,
    MessagesSquare, Mic, Monitor, Moon, MoreHorizontal, MoreVertical, MousePointerClick, NotebookText, Package,
    PackageCheck, PackageX, Palette, PanelLeftClose, PanelLeftOpen, Paperclip, Pause, PenLine, Pencil, Phone, Pin,
    Play, PlugZap, Plus, Power, Printer, ReceiptText, RefreshCw, Repeat, Reply, RotateCcw, Search, Send, Settings,
    Settings2, Share2, ShieldAlert, ShieldCheck, SlidersHorizontal, Smartphone, SmilePlus, Sparkles, Square, Star,
    StickyNote, Store, Strikethrough, Sun, Table, Tablet, Tag, Tags, ThumbsUp, Timer, Trash2, TrendingUp,
    TriangleAlert, Truck, Type, Undo2, Upload, User, UserCheck, UserPlus, UserRound, UserX, Users, Video, Wind,
    Wrench, X, XCircle, ZoomIn, ZoomOut, ReceiptIndianRupee as Receipt, Square as Unchecked,
} from 'lucide-react';
export type { LucideProps as IconProps } from 'lucide-react';
export { BRAND_LOGOS } from './brandMarks';
export const { WhatsAppLogo, RazorpayLogo } = brandMarks(MessageCircle, CreditCard);
