import { beforeEach, describe, expect, it } from 'vitest';
import { claudeWindow, markHooked, PaneMonitor, readPane } from '../src/claude/pane.js';
import { ClaudeTracker } from '../src/claude/tracker.js';
import { FakeTmuxClient } from '../src/tmux/fake.js';
import { memDb } from './helpers.js';

describe('readPane', () => {
  it('reads busy, waiting and idle from the bottom of the pane', () => {
    expect(readPane(['✻ Réflexion… (12s · esc to interrupt)', '', '> ']).busy).toBe(true);
    const dialog = ['Bash command', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', ' Esc to cancel'];
    expect(readPane(dialog)).toEqual({ busy: false, background: false, waiting: 'Do you want to proceed?' });
    const ask = ['Quelle base de données ?', '', '❯ 1. PostgreSQL', '  2. SQLite', '  3. Type something.', 'Enter to select · Esc to cancel'];
    expect(readPane(ask)).toEqual({ busy: false, background: false, waiting: 'Quelle base de données ?' });
    const perm = ['Do you want to proceed?', '❯ 1. Yes, and don’t ask again for npm commands', '  2. Yes', '  3. No, and tell Claude what to do differently'];
    expect(readPane(perm).waiting).toBe('Do you want to proceed?');
    expect(readPane(['Voici les étapes :', '1. Installer', '2. Lancer', '> ']).waiting).toBeNull();
    // The conversation quoting the dialog's words is not a dialog.
    const quoted = ['- « Esc to cancel » dans le pied de la boîte de dialogue ;', '- « Type something » (l’option de saisie libre) ;', '❯ ', '⏵⏵ bypass permissions on'];
    expect(readPane(quoted).waiting).toBeNull();
    expect(readPane(['> ', '? for shortcuts'])).toEqual({ busy: false, background: false, waiting: null });
  });

  it('sees the spinner on a narrow (phone) terminal', () => {
    const footer = ['╭──────────╮', '│ >        │', '╰──────────╯', '⏵⏵ bypass', 'permissions on', '(shift+tab to', 'cycle)'];
    expect(readPane(['✻ Thinking… (3s)', ...footer]).busy).toBe(true);
    expect(readPane(['✶ Cogitating…', ...footer]).busy).toBe(true);
    expect(readPane(['✻ Thinking… (3s · esc to', 'interrupt)', ...footer]).busy).toBe(true);
    const todos = ['✳ Running… (12s · ↑ 1.2k', 'tokens)', '  ⎿  ☒ Lire le code', '     ☐ Corriger le', '       bogue', '     ☐ Ajouter un', '       test'];
    expect(readPane([...todos, ...footer, '', ...footer]).busy).toBe(true);
    expect(readPane(['✻ Worked for 1m 3s', ...footer]).busy).toBe(false);
    expect(readPane(['- Une liste… et puis', ...footer]).busy).toBe(false);
  });

  it('sees subagents and scripts still running in the background', () => {
    // Real screen: the main loop is back at its prompt while a subagent runs.
    const screen = [
      '● Agent(Mois complet et fermetures)',
      '  ⎿  Backgrounded agent (↓ to manage · ctrl+o to expand)',
      '● Le thème suivant tourne.',
      '────────────────',
      '❯ ok pour D-121, continue',
      '────────────────',
      '  ⏵⏵ bypass permissions on (shift+tab to cycle) · ↓ to manage',
      '  ● main',
      '  ○ general-purpose  Inspection des conventions openapi.json      3m 8s · ↓ 124.9k tokens',
    ];
    expect(readPane(screen)).toEqual({ busy: false, background: true, waiting: null });
    expect(readPane(screen.slice(0, -2)).background).toBe(true); // footer hint alone
    expect(readPane([...screen.slice(0, -3), '  ● main', screen.at(-1)!]).background).toBe(true); // task row alone
    // The transcript line about a backgrounded agent is history, not a running task.
    expect(readPane([...screen.slice(0, 6), '  ⏵⏵ bypass permissions on (shift+tab to cycle)']).background).toBe(false);
  });

  it('ignores old scrollback', () => {
    const old = ['esc to interrupt', ...Array.from({ length: 30 }, (_, i) => `line ${i}`)];
    expect(readPane(old).busy).toBe(false);
  });
});

describe('PaneMonitor', () => {
  let db: ReturnType<typeof memDb>;
  let tmux: FakeTmuxClient;
  let tracker: ClaudeTracker;
  let mon: PaneMonitor;
  // The TUI redraws in place: replace the screen instead of appending.
  const screen = (...lines: string[]) => {
    tmux.sessions.get('web')!.lines = lines;
  };
  const status = () => tracker.get('web')?.status ?? 'idle';

  beforeEach(async () => {
    db = memDb();
    tmux = new FakeTmuxClient();
    tracker = new ClaudeTracker(db);
    mon = new PaneMonitor(db, tmux, tracker);
    await tmux.newSession('web', { cwd: '/', command: ['claude'], userOptions: { '@kae_kind': 'claude' } });
  });

  it('walks idle → working → waiting → working → done, with activity', async () => {
    await mon.poll();
    expect(status()).toBe('idle');
    screen('✻ Thinking… (3s · esc to interrupt)');
    await mon.poll();
    expect(status()).toBe('working');
    screen('Do you want to proceed?', '❯ 1. Yes', 'Esc to cancel');
    await mon.poll();
    expect(status()).toBe('waiting');
    expect(tracker.get('web')?.lastMessage).toBe('Do you want to proceed?');
    screen('✻ Running… (4s · esc to interrupt)');
    await mon.poll();
    expect(status()).toBe('working');
    screen('> ', '? for shortcuts');
    await mon.poll();
    expect(status()).toBe('working'); // one quiet reading is not enough
    await mon.poll();
    expect(status()).toBe('done');
    expect(tracker.activity().map((a) => a.status)).toEqual(['done', 'waiting', 'working']);
  });

  it('stays working while background tasks run after the main loop stops', async () => {
    screen('✻ Thinking… (3s · esc to interrupt)');
    await mon.poll();
    const idleWithTasks = ['> ', '⏵⏵ bypass permissions on (shift+tab to cycle) · ↓ to manage', '● main', '○ bash  npm test   12s · ↓ 1.2k tokens'];
    screen(...idleWithTasks);
    await mon.poll();
    await mon.poll();
    await mon.poll();
    expect(status()).toBe('working');
    screen('> ', '⏵⏵ bypass permissions on (shift+tab to cycle)');
    await mon.poll();
    await mon.poll();
    expect(status()).toBe('done');
    // Back to work only because of background tasks (e.g. after a restart): working again.
    screen(...idleWithTasks);
    await mon.poll();
    expect(status()).toBe('working');
    expect(tracker.get('web')?.lastMessage).toBe('Tâches en arrière-plan');
  });

  it('leaves sessions alone once a real hook event arrived', async () => {
    markHooked(db, 'web');
    screen('✻ Thinking… (3s · esc to interrupt)');
    await mon.poll();
    expect(status()).toBe('idle');
  });

  describe('Claude Code launched by hand in a terminal', () => {
    const term = (command: string) => {
      const s = tmux.sessions.get('shell')!;
      s.windows = [{ ...s.windows[0]!, command }];
    };
    const termStatus = () => tracker.get('shell')?.status ?? null;

    beforeEach(async () => {
      await tmux.newSession('shell', { cwd: '/', command: ['bash'], userOptions: { '@kae_kind': 'terminal' } });
    });

    it('reads the status while Claude Code runs, and forgets it once it is quit', async () => {
      tmux.sessions.get('shell')!.lines = ['✻ Thinking… (3s · esc to interrupt)'];
      await mon.poll();
      expect(termStatus()).toBeNull(); // plain shell: not read

      term('claude');
      await mon.poll();
      expect(termStatus()).toBe('working');
      tmux.sessions.get('shell')!.lines = ['Do you want to proceed?', '❯ 1. Yes', 'Esc to cancel'];
      await mon.poll();
      expect(termStatus()).toBe('waiting');

      term('bash');
      await mon.poll();
      expect(termStatus()).toBeNull();
    });

    it('keeps the state reported by hooks after Claude Code is quit', async () => {
      term('claude');
      markHooked(db, 'shell');
      tracker.apply({ session: 'shell', hook: 'SessionEnd', ts: 1, claudeSessionId: null, transcriptPath: null, cwd: null, prompt: null, toolName: null, toolSummary: null, message: null, notificationType: null, reason: null });
      term('bash');
      await mon.poll();
      expect(termStatus()).toBe('idle');
    });
  });
});

describe('claudeWindow', () => {
  const session = (windows: { index: number; active: boolean; command: string }[]) => ({
    name: 's', createdAt: 0, activityAt: 0, attached: 0, kind: 'terminal', project: null, template: null, sshHost: null, deadStatus: null,
    windows: windows.map((w) => ({ ...w, name: w.command, path: '/' })),
  });

  it('finds Claude Code by process name, native installs included, preferring the active window', () => {
    expect(claudeWindow(session([{ index: 0, active: true, command: 'bash' }]))).toBeNull();
    expect(claudeWindow(session([{ index: 0, active: true, command: 'bash' }, { index: 1, active: false, command: '2.1.30' }]))?.index).toBe(1);
    expect(
      claudeWindow(session([{ index: 0, active: false, command: 'claude' }, { index: 2, active: true, command: 'claude' }]))?.index,
    ).toBe(2);
  });
});
