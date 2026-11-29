import type { SessionInfo } from '@kae/shared';
import { Plus, SquareTerminal } from 'lucide-react';
import { Link } from 'wouter';
import { useEffect, useState } from 'react';
import { useLive } from '../lib/live';
import { STATUS } from '../lib/status';
import { SessionCard, SessionCardSkeleton } from './SessionCard';
import { Button, EmptyState, StatusDot, cx } from './ui';

function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(t);
  }, [intervalMs]);
  return now;
}

export function Summary({ sessions }: { sessions: SessionInfo[] }) {
  const waiting = sessions.filter((s) => s.claude?.status === 'waiting').length;
  const working = sessions.filter((s) => s.claude?.status === 'working').length;
  const errors = sessions.filter((s) => s.claude?.status === 'error').length;
  const parts: { key: 'waiting' | 'working' | 'error'; n: number; label: string }[] = [];
  if (waiting) parts.push({ key: 'waiting', n: waiting, label: waiting > 1 ? "t'attendent" : "t'attend" });
  if (working) parts.push({ key: 'working', n: working, label: working > 1 ? 'travaillent' : 'travaille' });
  if (errors) parts.push({ key: 'error', n: errors, label: errors > 1 ? 'en erreur' : 'en erreur' });
  if (parts.length === 0) {
    return (
      <p className="text-[13px] text-muted">
        {sessions.length} session{sessions.length > 1 ? 's' : ''} · rien ne t’attend
      </p>
    );
  }
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
      {parts.map((p) => (
        <span key={p.key} className={`inline-flex items-center gap-1.5 font-medium ${STATUS[p.key].text}`}>
          <StatusDot status={p.key} />
          <span className="tabular">{p.n}</span> {p.label}
        </span>
      ))}
      <span className="text-faint">
        · {sessions.length} au total
      </span>
    </p>
  );
}

export function SessionList({ selected, onNew, compact }: { selected?: string; onNew: () => void; compact?: boolean }) {
  const { sessions } = useLive();
  const now = useNow();

  if (!sessions) {
    return (
      <div className="space-y-3" aria-busy="true" aria-label="Chargement des sessions">
        <SessionCardSkeleton />
        <SessionCardSkeleton />
        <SessionCardSkeleton />
      </div>
    );
  }
  if (sessions.length === 0) {
    return (
      <EmptyState
        icon={<SquareTerminal className="size-6" />}
        title="Aucune session"
        action={
          <Button variant="primary" size="lg" onClick={onNew}>
            <Plus className="size-4" aria-hidden />
            Lance ta première session
          </Button>
        }
      >
        Lance ta première : un terminal sur le serveur, ou Claude sur un de tes projets.
      </EmptyState>
    );
  }
  return (
    <ul className="space-y-3" aria-label="Sessions">
      {sessions.map((s) => (
        <li key={s.name}>
          <SessionCard session={s} selected={s.name === selected} now={now} compact={compact} />
        </li>
      ))}
    </ul>
  );
}

/** Up to two letters standing for a session name: "kae-web" → "KW", "notes" → "NO". */
export function sessionInitials(name: string): string {
  const parts = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (parts.length === 0) return name.slice(0, 2).toUpperCase() || '?';
  const letters = parts.length > 1 ? parts[0]![0]! + parts[1]![0]! : parts[0]!.slice(0, 2);
  return letters.toUpperCase();
}

/** Compact session tiles (initials, coloured by status) for the collapsed desktop sidebar. */
export function RailSessions({ selected }: { selected?: string }) {
  const { sessions } = useLive();
  if (!sessions || sessions.length === 0) return null;
  return (
    <ul aria-label="Accès rapide aux sessions" className="flex flex-col items-center gap-2">
      {sessions.map((s) => {
        const status = s.claude?.status;
        const meta = status ? STATUS[status] : null;
        const active = s.name === selected;
        const label = meta ? `${s.name} — ${meta.label}` : s.name;
        return (
          <li key={s.name}>
            <Link
              href={`/s/${encodeURIComponent(s.name)}`}
              aria-current={active ? 'page' : undefined}
              aria-label={label}
              title={label}
              data-testid={`rail-session-${s.name}`}
              className={cx(
                'relative flex size-10 items-center justify-center rounded-md border font-mono text-[12px] font-bold tracking-tight transition-[border-color,background,box-shadow] duration-200',
                meta ? cx(meta.soft, meta.text, 'border-current/30 hover:border-current/60') : 'border-line bg-surface-2 text-muted hover:border-line-strong',
                active && 'ring-2 ring-fg/70 ring-offset-2 ring-offset-elevated',
              )}
            >
              {sessionInitials(s.name)}
              {status && (
                <StatusDot status={status} className="absolute -right-0.5 -top-0.5 size-2.5 ring-2 ring-elevated" />
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
