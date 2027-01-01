import type { OperationGroup } from '../core/contracts/operations.js';
import { AbortedError, UserError } from '../core/errors.js';
import { Executor } from '../core/executor/executor.js';
import { Journal, type UndoReport } from '../core/executor/journal.js';
import type { Ui } from './ui.js';

export interface RunPlan {
  root: string;
  command: string;
  groups: OperationGroup[];
  /** Only init can be resumed, because it records its answers here. */
  request?: unknown;
  /** Continue this journal instead of starting a new one. */
  journal?: Journal;
  install?: boolean;
  done?: () => void;
}

const controller = new AbortController();
export const interrupted = controller.signal;
let interrupts = 0;
process.on('SIGINT', () => {
  if (++interrupts > 1) process.exit(130);
  controller.abort();
});

export function printUndo(ui: Ui, report: UndoReport): void {
  ui.line(`\nRolled back: ${report.removed} files removed, ${report.restored} restored.`);
  if (report.leftAlone.length > 0) {
    ui.line('These files changed after the run, so they were left alone:');
    for (const f of report.leftAlone) ui.line(`  ${f}`);
  }
  printSaved(ui, report);
}

function printSaved(ui: Ui, report: UndoReport): void {
  if (report.savedCopies)
    ui.line(
      `The command was stopped suddenly, so your own edits may be among the undone changes. Copies are in ${report.savedCopies}`,
    );
}

export async function runPlan(ui: Ui, plan: RunPlan): Promise<void> {
  const executor = new Executor({
    root: plan.root,
    reporter: ui,
    dryRun: Boolean(ui.options.dryRun),
    install: plan.install ?? true,
    signal: controller.signal,
    ...(ui.options.verbose ? { verbose: true } : {}),
  });

  if (ui.options.dryRun) {
    await executor.run(plan.groups, null);
    ui.notes(executor.notes.filter((n) => n.level !== 'todo'));
    ui.line('\nDry run: nothing was changed.');
    ui.result(true, executor.notes);
    return;
  }

  const journal = plan.journal ?? (await startJournal(plan));
  for (;;) {
    try {
      await journal.setStatus('running');
      await executor.run(plan.groups, journal);
      await journal.setStatus('done');
      ui.notes(executor.notes);
      plan.done?.();
      ui.result(true, executor.notes);
      return;
    } catch (error) {
      await journal.setStatus('failed');
      if (await recover(ui, plan, journal, error)) continue;
      throw error;
    }
  }
}

async function startJournal(plan: RunPlan): Promise<Journal> {
  const old = await Journal.open(plan.root);
  if (old && old.data.status !== 'done' && old.data.request !== undefined && old.data.entries.length > 0) {
    throw new UserError(
      'The last "joinends init" here did not finish.',
      'Run "joinends resume" to continue it, or "joinends rollback" to undo it.',
    );
  }
  // Trying a failed command again must not throw away what the project looked like before the first try.
  if (old && old.data.status !== 'done' && old.data.command === plan.command && old.data.entries.length > 0) {
    old.data.completedGroups = [];
    return old;
  }
  return Journal.start(plan.root, plan.command, plan.request);
}

/** Asks what to do after a failure. Returns true to try again. */
async function recover(ui: Ui, plan: RunPlan, journal: Journal, error: unknown): Promise<boolean> {
  if (journal.data.entries.length === 0) {
    await journal.discard();
    return false;
  }
  const mode = ui.options.onFailure ?? 'ask';
  const aborted = error instanceof AbortedError;
  if (mode === 'ask' && ui.interactive) ui.line(`\n${(error as Error).message}`);
  const choice =
    mode !== 'ask'
      ? mode
      : await ui.choose({
          message: 'It did not finish. What should happen to the changes so far?',
          flag: '--on-failure',
          fallback: 'keep' as 'keep' | 'retry' | 'rollback',
          options: [
            { value: 'keep', label: 'Keep them, and decide later' },
            ...(aborted ? [] : [{ value: 'retry' as const, label: 'Undo the failed step and try it again' }]),
            { value: 'rollback', label: 'Undo everything this command did' },
          ],
        });

  if (choice === 'rollback') {
    printUndo(ui, await journal.undo());
    await journal.discard();
    return false;
  }
  if (choice === 'retry') {
    await undoUnfinished(ui, plan, journal);
    return true;
  }
  if (await journal.dropIfUnchanged()) return false;
  ui.line(
    plan.request === undefined
      ? '\nThe changes so far were kept. Run the same command again to continue, or "joinends rollback" to undo them.'
      : '\nThe finished parts were kept. Run "joinends resume" to continue, or "joinends rollback" to undo everything.',
  );
  if (process.cwd() !== plan.root) ui.line(`Use --cwd ${JSON.stringify(plan.root)} from this folder.`);
  return false;
}

export async function undoUnfinished(ui: Ui, plan: Pick<RunPlan, 'groups'>, journal: Journal): Promise<void> {
  for (const group of [...plan.groups].reverse()) {
    if (!journal.data.completedGroups.includes(group.id)) printSaved(ui, await journal.undo(group.id));
  }
}
