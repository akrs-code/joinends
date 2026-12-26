/**
 * Everything the CLI does to the disk is one of these. Adapters, recipes and
 * skills return them; only core/executor runs them. Dry-run prints the same list.
 * All paths are absolute.
 */
export type PatchResult =
  | { status: 'changed'; content: string }
  | { status: 'already-applied' }
  | { status: 'cannot-apply'; reason: string; manualStep: string };

export interface RunOperation {
  kind: 'run';
  bin: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  /** Paths this command may create or change: snapshotted first, so it can be undone. */
  touches: string[];
  /** Arguments for the tool's own preview mode, used by --dry-run when the app exists. */
  previewArgs?: string[];
  /** What to expect, shown in dry-run when the tool has no preview mode. */
  expect?: string;
  /** Files that must exist afterwards. Some tools report success even when they did nothing. */
  creates?: string[];
  /** Downloads or installs packages; skipped by --no-install. */
  installs?: boolean;
  /** What usually fixes a failure of this command, such as a missing system library. */
  failureHint?: string;
}

export type Operation =
  | RunOperation
  | {
      kind: 'write';
      path: string;
      content: string | Uint8Array;
      /** "replace" is only for files whose replacement the user has already agreed to. */
      ifExists: 'skip' | 'fail' | 'replace';
    }
  | {
      kind: 'patch';
      path: string;
      label: string;
      /** Starting content when the file does not exist. Without it, a missing file cannot be patched. */
      createWith?: string;
      apply(current: string): PatchResult | Promise<PatchResult>;
    }
  | { kind: 'env'; path: string; heading: string; entries: EnvEntry[]; replaceExisting: boolean }
  /** Only for things created earlier in the same run. */
  | { kind: 'remove'; path: string; reason: string }
  | { kind: 'link'; path: string; target: string }
  | { kind: 'note'; level: 'info' | 'warn' | 'todo'; text: string; url?: string };

export interface EnvEntry {
  key: string;
  placeholder: string;
  comment?: string;
}

/** A checkpoint. It is planned just before it runs, so it can read what earlier groups created. */
export interface OperationGroup {
  id: string;
  title: string;
  plan(): Promise<Operation[]>;
}
