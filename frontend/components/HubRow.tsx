import React from 'react';
import { ChevronRight } from 'lucide-react';
import { Badge } from './ui';

/** A row on a hub page (My Space, Invites): opens its page; without `onClick` it's not built yet. */
export const HubRow: React.FC<{ icon: React.ReactNode; title: string; line: string; status?: React.ReactNode; onClick?: () => void }> = ({ icon, title, line, status, onClick }) => (
    <li className="task-row">
        <button type="button" onClick={onClick} disabled={!onClick}
            className="w-full flex items-center gap-3 px-2 py-3 text-left rounded-xl active-scale disabled:cursor-default disabled:active:scale-100">
            <span className="w-10 h-10 shrink-0 rounded-full neu-inset flex items-center justify-center text-brand-900 dark:text-gold-400">{icon}</span>
            <span className="flex-1 min-w-0">
                <span className="block font-serif text-[15.5px] leading-snug truncate text-gray-900 dark:text-white">{title}</span>
                <span className="block mt-0.5 text-[11.5px] text-[var(--neu-text-dim)] truncate">{line}</span>
            </span>
            {status}
            {onClick ? <ChevronRight size={16} className="shrink-0 text-[var(--neu-text-dim)]" aria-hidden /> : <Badge>Coming soon</Badge>}
        </button>
    </li>
);
