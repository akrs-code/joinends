import { stripVTControlCharacters, styleText } from 'node:util';
import { cancel, confirm, isCancel, select, text } from '@clack/prompts';
import { AbortedError, UsageError } from '../core/errors.js';
import type { Note, Reporter } from '../core/executor/executor.js';
import type { CheckResult } from '../core/preflight/check.js';

export interface GlobalOptions {
  dryRun?: boolean;
  yes?: boolean;
  json?: boolean;
  cwd?: string;
  onFailure?: 'ask' | 'keep' | 'rollback';
  verbose?: boolean;
}

export class Ui implements Reporter {
  readonly interactive: boolean;
  private readonly steps: { status: string; text: string; detail?: string }[] = [];

  constructor(readonly options: GlobalOptions) {
    this.interactive = Boolean(
      process.stdin.isTTY && process.stdout.isTTY && !options.yes && !options.json && !process.env['CI'],
    );
  }

  /** With --json, stdout holds only the JSON document. */
  line(message = ''): void {
    (this.options.json ? process.stderr : process.stdout).write(`${message}\n`);
  }

  group(title: string): void {
    this.line(`\n${styleText('bold', title)}`);
  }

  start(message: string): void {
    this.line(styleText('dim', `  … ${message}`));
  }

  step(status: 'done' | 'same' | 'warn' | 'plan' | 'fail', message: string, detail?: string): void {
    this.steps.push({ status, text: message, ...(detail ? { detail } : {}) });
    const icon = {
      done: styleText('green', '✓'),
      same: styleText('dim', '='),
      warn: styleText('yellow', '!'),
      plan: styleText('cyan', '•'),
      fail: styleText('red', '✗'),
    }[status];
    const short = detail && !detail.includes('\n');
    this.line(`  ${icon} ${message}${short ? styleText('dim', `  (${detail})`) : ''}`);
    if (detail && !short)
      for (const l of detail.split('\n')) this.line(styleText('dim', `      ${stripVTControlCharacters(l)}`));
  }

  notes(notes: Note[]): void {
    const seen = new Set<string>();
    const unique = notes.filter((n) => !seen.has(n.text + (n.url ?? '')) && seen.add(n.text + (n.url ?? '')));
    const show = (title: string, level: Note['level']): void => {
      const items = unique.filter((n) => n.level === level);
      if (items.length === 0) return;
      this.line(`\n${styleText('bold', title)}`);
      for (const n of items) this.line(`  - ${n.text.replace(/\n/g, '\n    ')}${n.url ? ` ${n.url}` : ''}`);
    };
    show('Warnings', 'warn');
    show('Next steps', 'todo');
    show('Notes', 'info');
  }

  result(ok: boolean, notes: Note[], extra: Record<string, unknown> = {}): void {
    if (this.options.json)
      process.stdout.write(
        `${JSON.stringify({ ok, dryRun: Boolean(this.options.dryRun), steps: this.steps, notes, ...extra }, null, 2)}\n`,
      );
  }

  checks(results: CheckResult[]): void {
    for (const r of results) {
      this.line(
        `  ${r.ok ? styleText('green', '✓') : styleText('red', '✗')} ${r.bin} ${r.found ?? ''} ${styleText('dim', `(${r.range})`)}${r.problem ? `: ${r.problem}` : ''}`,
      );
      if (r.hint) this.line(`      ${r.hint.text}\n      ${r.hint.url}`);
    }
  }

  private guard<T>(value: T): Exclude<T, symbol> {
    if (!isCancel(value)) return value as Exclude<T, symbol>;
    cancel('Stopped. Nothing was changed.');
    throw new AbortedError();
  }

  /** Every question names the flag that answers it, so nothing can hang in CI. */
  async choose<T extends string>(q: {
    message: string;
    flag: string;
    options: { value: T; label: string }[];
    fallback?: T;
  }): Promise<T> {
    if (!this.interactive) {
      if (q.fallback !== undefined) return q.fallback;
      throw new UsageError(`${q.message}: pass ${q.flag}.`, `Options: ${q.options.map((o) => o.value).join(', ')}`);
    }
    const options = q.options as Parameters<typeof select<T>>[0]['options'];
    return this.guard(
      await select<T>({ message: q.message, options, ...(q.fallback ? { initialValue: q.fallback } : {}) }),
    );
  }

  async ask(q: { message: string; flag: string; validate: (v: string) => string | undefined }): Promise<string> {
    if (!this.interactive) throw new UsageError(`${q.message}: pass ${q.flag}.`);
    return this.guard(await text({ message: q.message, validate: (v) => q.validate(v ?? '') }));
  }

  async confirm(message: string, whenSilent: boolean): Promise<boolean> {
    return this.interactive ? this.guard(await confirm({ message, initialValue: false })) : whenSilent;
  }
}
