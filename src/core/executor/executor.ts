import { cp, readFile, rm, symlink } from 'node:fs/promises';
import { dirname, relative } from 'node:path';
import type { Operation, OperationGroup, RunOperation } from '../contracts/operations.js';
import { mergeEnv } from '../env/merge.js';
import { AbortedError, UserError } from '../errors.js';
import { normalizeText, restoreText } from '../text.js';
import { isInside, pathType, readText, realPlace, toPosix, writeAtomic } from './files.js';
import type { Journal } from './journal.js';
import { runProcess } from './process.js';

export interface Reporter {
  group(title: string): void;
  /** Called before a step that can take a while. */
  start(text: string): void;
  step(status: 'done' | 'same' | 'warn' | 'plan', text: string, detail?: string): void;
}

export interface Note {
  level: 'info' | 'warn' | 'todo';
  text: string;
  url?: string;
}

export interface ExecutorOptions {
  root: string;
  reporter: Reporter;
  dryRun: boolean;
  /** False turns package installs into to-do notes. */
  install: boolean;
  signal?: AbortSignal;
  verbose?: boolean;
}

export class Executor {
  readonly notes: Note[] = [];

  constructor(private readonly opts: ExecutorOptions) {}

  private show(path: string): string {
    return toPosix(relative(this.opts.root, path)) || '.';
  }

  /** Runs groups in order. Groups already completed in the journal are skipped. */
  async run(groups: OperationGroup[], journal: Journal | null): Promise<void> {
    for (const group of groups) {
      if (journal?.data.completedGroups.includes(group.id)) continue;
      this.throwIfAborted();
      const operations = await group.plan();
      const visible = operations.some((o) => o.kind !== 'note');
      if (visible) this.opts.reporter.group(group.title);
      for (const planned of operations) {
        this.throwIfAborted();
        const operation = await this.followLinks(planned);
        if (operation === null) continue;
        if (this.opts.dryRun || !journal) await this.preview(operation);
        else await this.execute(operation, group.id, journal);
      }
      await journal?.completeGroup(group.id);
    }
  }

  private throwIfAborted(): void {
    if (this.opts.signal?.aborted) throw new AbortedError();
  }

  /**
   * Points an operation at the real file behind a link, so the link itself stays. A project from
   * someone else may hold links that lead out of it, and nothing is changed there.
   */
  private async followLinks(op: Operation): Promise<Operation | null> {
    if (op.kind === 'note') return op;
    const path = op.kind === 'run' ? op.cwd : op.path;
    // Links and removals are about the name itself, so only the folder it is in counts.
    const follows = op.kind !== 'link' && op.kind !== 'remove';
    if (!isInside(this.opts.root, path)) return op;
    // What is there already is kept, wherever it leads.
    if ((op.kind === 'link' || (op.kind === 'write' && op.ifExists === 'skip')) && (await pathType(path)) !== 'missing')
      return op;
    const real = await realPlace(follows ? path : dirname(path));
    if (!isInside(await realPlace(this.opts.root), real)) {
      const reason = 'it is behind a link to a place outside the project';
      if (op.kind !== 'patch' && op.kind !== 'env')
        throw new UserError(`${this.show(path)} was not changed: ${reason}.`);
      const step = op.kind === 'env' ? `add ${op.entries.map((e) => e.key).join(', ')}` : op.label;
      this.manual(this.show(path), step, reason, step);
      return null;
    }
    return (op.kind === 'patch' || op.kind === 'env' || op.kind === 'write') && (await pathType(path)) === 'link'
      ? { ...op, path: real }
      : op;
  }

  private skipInstall(op: RunOperation): boolean {
    if (!op.installs || this.opts.install) return false;
    this.notes.push({ level: 'todo', text: `Run "${commandLine(op)}" in ${this.show(op.cwd)}/` });
    return true;
  }

  private async execute(op: Operation, group: string, journal: Journal): Promise<void> {
    const { reporter } = this.opts;
    switch (op.kind) {
      case 'note':
        this.notes.push(op);
        return;

      case 'run': {
        if (this.skipInstall(op)) return;
        const label = commandLine(op);
        reporter.start(label);
        await journal.makeDir(group, op.cwd);
        const result = await journal.track(group, op.touches, () =>
          runProcess(op.bin, op.args, {
            cwd: op.cwd,
            ...(op.env ? { env: op.env } : {}),
            ...(this.opts.signal ? { signal: this.opts.signal } : {}),
            ...(this.opts.verbose ? { verbose: true } : {}),
          }),
        );
        if (result.canceled) throw new AbortedError();
        if (result.missing)
          throw new UserError(`"${op.bin}" was not found.`, 'Run "joinends doctor" to see how to install it.');
        if (result.code !== 0) {
          // Composer ends its errors with a long list of every PHP settings file.
          const lines = result.output
            .trim()
            .split('\n')
            .filter((l) => !/^\s+- .*\.ini$/.test(l));
          const problem = lines.findIndex((l) => /^\s*Problem 1$/.test(l));
          const tail = (problem >= 0 ? lines.slice(problem, problem + 20) : lines.slice(-20)).join('\n');
          throw new UserError(
            `This command failed with exit code ${result.code}:\n  ${label}\n\n${tail}`,
            op.failureHint,
          );
        }
        for (const file of op.creates ?? []) {
          if ((await pathType(file)) === 'missing') {
            throw new UserError(
              `This command finished but did not create ${this.show(file)}:\n  ${label}\n\n${result.output.trim()}`,
            );
          }
        }
        reporter.step('done', label);
        return;
      }

      case 'write': {
        const exists = (await pathType(op.path)) !== 'missing';
        if (exists && op.ifExists === 'skip') return reporter.step('same', this.show(op.path), 'already exists, kept');
        if (exists && op.ifExists === 'fail') throw new UserError(`${this.show(op.path)} already exists.`);
        await this.save(journal, group, op.path, op.content);
        return reporter.step('done', `${exists ? 'update' : 'create'} ${this.show(op.path)}`);
      }

      case 'remove': {
        if ((await pathType(op.path)) === 'missing') return;
        await journal.track(group, [op.path], () => rm(op.path, { recursive: true, force: true, maxRetries: 3 }));
        return reporter.step('done', `remove ${this.show(op.path)}`, op.reason);
      }

      case 'link': {
        if ((await pathType(op.path)) !== 'missing')
          return reporter.step('same', this.show(op.path), 'already exists, kept');
        await journal.makeDir(group, dirname(op.path));
        const linked = await journal.track(group, [op.path], async () => {
          try {
            await symlink(relative(dirname(op.path), op.target), op.path, 'dir');
            return true;
          } catch (e) {
            // Windows needs extra rights for symlinks.
            if (!['EPERM', 'EACCES', 'ENOSYS'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
            await cp(op.target, op.path, { recursive: true });
            return false;
          }
        });
        return reporter.step('done', `${linked ? 'link' : 'copy'} ${this.show(op.path)} from ${this.show(op.target)}`);
      }

      case 'patch':
      case 'env': {
        const raw = await readText(op.path);
        const { text, style } = normalizeText(raw ?? '');
        const next = await this.transform(op, raw === null ? null : text);
        if (next === null) return;
        await this.save(journal, group, op.path, restoreText(next.content, style));
        return reporter.step('done', next.label);
      }
    }
  }

  private async save(journal: Journal, group: string, path: string, content: string | Uint8Array): Promise<void> {
    await journal.makeDir(group, dirname(path));
    await journal.track(group, [path], () => writeAtomic(path, content));
  }

  /** Works out new file content for patch and env operations, and reports when nothing changes. */
  private async transform(
    op: Extract<Operation, { kind: 'patch' | 'env' }>,
    current: string | null,
  ): Promise<{ content: string; label: string } | null> {
    const { reporter } = this.opts;
    const file = this.show(op.path);

    if (op.kind === 'env') {
      const merged = mergeEnv(current ?? '', op.entries, op);
      for (const k of merged.kept) {
        this.notes.push({
          level: 'todo',
          text: `${file} already has ${k.commentedOut ? 'a commented-out ' : ''}${k.key}=${k.current}, so it was kept. ${op.heading} needs ${k.key}=${k.wanted}. Change it yourself, or run again with --replace-env.`,
        });
      }
      const parts = [
        ...(merged.added.length ? [`add ${merged.added.join(', ')}`] : []),
        ...merged.replaced.map((r) => `${r.key}: ${r.from} -> ${r.to}`),
      ];
      if (parts.length === 0) {
        reporter.step(
          merged.kept.length ? 'warn' : 'same',
          file,
          merged.kept.length ? 'existing keys kept, see below' : 'already up to date',
        );
        return null;
      }
      return { content: merged.content, label: `${file}: ${parts.join('; ')}` };
    }

    if (current === null && op.createWith === undefined) {
      this.manual(file, op.label, 'the file does not exist', op.label);
      return null;
    }
    const result = await op.apply(current ?? op.createWith ?? '');
    if (result.status === 'changed') return { content: result.content, label: `${file}: ${op.label}` };
    if (result.status === 'already-applied') reporter.step('same', file, 'already up to date');
    else this.manual(file, op.label, result.reason, result.manualStep);
    return null;
  }

  private manual(file: string, label: string, reason: string, step: string): void {
    this.opts.reporter.step('warn', `${file}: ${label}`, `not done, ${reason}`);
    this.notes.push({ level: 'todo', text: `${file}: ${step}` });
  }

  private async preview(op: Operation): Promise<void> {
    const { reporter } = this.opts;
    switch (op.kind) {
      case 'note':
        this.notes.push(op);
        return;
      case 'run': {
        if (this.skipInstall(op)) return;
        let detail = op.expect;
        if (op.previewArgs && (await pathType(op.cwd)) === 'dir') {
          const result = await runProcess(op.bin, op.previewArgs, { cwd: op.cwd });
          if (result.code === 0) detail = result.output.trim();
        }
        return reporter.step('plan', `run    ${commandLine(op)}`, detail);
      }
      case 'write': {
        const exists = (await pathType(op.path)) !== 'missing';
        return exists && op.ifExists === 'skip'
          ? reporter.step('same', this.show(op.path), 'already exists, kept')
          : reporter.step('plan', `${exists ? 'update' : 'create'} ${this.show(op.path)}`);
      }
      case 'remove':
        return reporter.step('plan', `remove ${this.show(op.path)}`, op.reason);
      case 'link':
        return reporter.step('plan', `link   ${this.show(op.path)} -> ${this.show(op.target)}`);
      case 'patch':
      case 'env': {
        const raw = await readFile(op.path, 'utf8').catch(() => null);
        const what = op.kind === 'env' ? `add ${op.entries.map((e) => e.key).join(', ')}` : op.label;
        if (raw === null) return reporter.step('plan', `patch  ${this.show(op.path)}: ${what}`);
        const next = await this.transform(op, normalizeText(raw).text);
        if (next) reporter.step('plan', `patch  ${next.label}`);
      }
    }
  }
}

export const commandLine = (op: Pick<RunOperation, 'bin' | 'args'>): string =>
  [op.bin, ...op.args].map((a) => (/[\s"]/.test(a) ? JSON.stringify(a) : a)).join(' ');
