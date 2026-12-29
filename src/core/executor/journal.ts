import { copyFile, mkdir, readdir, rename, rm, rmdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import {
  ensureDir,
  gitFolders,
  hash,
  hashPath,
  isEmptyOrMissing,
  listFiles,
  mixedFolders,
  pathType,
  readText,
  writeAtomic,
} from './files.js';

interface Snapshot {
  scope: string;
  /** "missing" and "empty" scopes were created by us, so they can be removed whole. */
  was: 'missing' | 'empty' | 'filled';
  before: Record<string, { hash: string; backup: string }>;
  /** Null while the change is still running, or if the process was killed. */
  after: Record<string, string> | null;
  /** The .git folders it left behind, with a hash of everything in each. */
  repositories?: Record<string, string>;
  /** The dist and vendor folders there when the command ended. Absent if it was killed. */
  mixed?: Record<string, string>;
}
export type JournalEntry = { group: string } & (
  | { kind: 'mkdir'; path: string }
  | { kind: 'change'; snapshots: Snapshot[] }
);

export interface JournalData {
  version: 1;
  root: string;
  command: string;
  startedAt: string;
  status: 'running' | 'failed' | 'done';
  /** Lets `joinends resume` plan the same init again. */
  request?: unknown;
  completedGroups: string[];
  entries: JournalEntry[];
  backupCount: number;
}

export interface UndoReport {
  restored: number;
  removed: number;
  /** Files changed after the run; left as they are. */
  leftAlone: string[];
  /** Folder with copies of what was undone, when a killed command makes it unclear who changed it. */
  savedCopies?: string;
}

/**
 * Lives outside the project (~/.joinends/state), because init needs an empty target
 * folder and backups may contain an .env file that must never be committed.
 */
export class Journal {
  private constructor(
    readonly dir: string,
    readonly data: JournalData,
    /** False until the first change. The undo data of the command before stays in place until then. */
    private onDisk: boolean,
  ) {}

  static dirFor(root: string): string {
    const base = process.env['JOINENDS_STATE_DIR'] ?? join(homedir(), '.joinends', 'state');
    return join(base, hash(resolve(root)).slice(0, 16));
  }

  static async start(root: string, command: string, request?: unknown): Promise<Journal> {
    const data: JournalData = {
      version: 1,
      root: resolve(root),
      command,
      startedAt: new Date().toISOString(),
      status: 'running',
      ...(request === undefined ? {} : { request }),
      completedGroups: [],
      entries: [],
      backupCount: 0,
    };
    return new Journal(Journal.dirFor(root), data, false);
  }

  /** Sets the undo data of the command before aside, because this one is about to change something. */
  private async begin(): Promise<void> {
    if (this.onDisk) return;
    await rm(previous(this.dir), { recursive: true, force: true });
    if ((await pathType(this.dir)) !== 'missing') await rename(this.dir, previous(this.dir));
    await mkdir(join(this.dir, 'backups'), { recursive: true, mode: 0o700 });
    this.onDisk = true;
    await this.save();
  }

  static async open(root: string): Promise<Journal | null> {
    const dir = Journal.dirFor(root);
    const text = await readText(join(dir, 'journal.json'));
    if (text === null) return null;
    const journal = new Journal(dir, JSON.parse(text) as JournalData, true);
    return journal.data.status === 'failed' && (await journal.dropIfUnchanged()) ? Journal.open(root) : journal;
  }

  /** Removes all undo data of a project. */
  static async forget(root: string): Promise<void> {
    const dir = Journal.dirFor(root);
    for (const path of [previous(dir), dir]) await rm(path, { recursive: true, force: true });
  }

  async save(): Promise<void> {
    if (this.onDisk) await writeAtomic(join(this.dir, 'journal.json'), JSON.stringify(this.data));
  }

  /** For a command that is undone. The project is then as the command before it left it. */
  async discard(): Promise<void> {
    if (!this.onDisk) return;
    await rm(this.dir, { recursive: true, force: true });
    if ((await pathType(previous(this.dir))) !== 'missing') await rename(previous(this.dir), this.dir);
    this.onDisk = false;
  }

  /** Goes back to the undo data of the command before, if there is any and this one changed nothing. */
  async dropIfUnchanged(): Promise<boolean> {
    if (!this.onDisk) return true;
    if ((await pathType(previous(this.dir))) === 'missing' || (await this.changedSomething())) return false;
    await this.discard();
    return true;
  }

  private async changedSomething(): Promise<boolean> {
    for (const entry of this.data.entries) {
      if (entry.kind === 'mkdir') return true;
      for (const { scope, was, before, after } of entry.snapshots) {
        if (after === null) return true;
        const files = Object.keys(after);
        if (files.length !== Object.keys(before).length || files.some((f) => after[f] !== before[f]?.hash)) return true;
        // A new folder may be empty, or hold only packages.
        if (
          was === 'missing'
            ? (await pathType(scope)) !== 'missing'
            : was === 'empty' && !(await isEmptyOrMissing(scope))
        )
          return true;
      }
    }
    return false;
  }

  async setStatus(status: JournalData['status']): Promise<void> {
    this.data.status = status;
    if (status === 'running') await this.noticeChanges();
    else for (const s of this.newFolders()) s.mixed = { ...(await mixedFolders(s.scope)), ...marked(s) };
    await this.save();
    if (status === 'done' && !(await this.dropIfUnchanged()))
      await rm(previous(this.dir), { recursive: true, force: true });
  }

  private newFolders(): Snapshot[] {
    return this.data.entries.flatMap((e) => (e.kind === 'change' ? e.snapshots.filter((s) => s.was !== 'filled') : []));
  }

  /** Before a command goes on after a failure: what changed in between is work of the user, and stays marked so. */
  private async noticeChanges(): Promise<void> {
    for (const s of this.newFolders())
      for (const folder of await usersFolders(s)) s.mixed = { ...s.mixed, [folder]: USERS };
  }

  async completeGroup(id: string): Promise<void> {
    this.data.completedGroups.push(id);
    await this.save();
  }

  async makeDir(group: string, path: string): Promise<void> {
    if ((await pathType(path)) === 'missing') await this.begin();
    const created = await ensureDir(path);
    for (const dir of created) this.data.entries.push({ group, kind: 'mkdir', path: dir });
    if (created.length > 0) await this.save();
  }

  /** Records what is there now, runs the change, then records what it left behind. */
  async track<T>(group: string, scopes: string[], change: () => Promise<T>): Promise<T> {
    await this.begin();
    const snapshots: Snapshot[] = [];
    for (const scope of scopes) snapshots.push(await this.snapshot(scope));
    this.data.entries.push({ group, kind: 'change', snapshots });
    await this.save();
    try {
      return await change();
    } finally {
      for (const s of snapshots) {
        const after: Record<string, string> = {};
        for (const file of await listFiles(s.scope)) after[file] = (await hashPath(file)) ?? '';
        s.after = after;
        s.repositories = {};
        for (const git of await gitFolders(s.scope)) s.repositories[git] = await hashFolder(git);
      }
      await this.save();
    }
  }

  private async snapshot(scope: string): Promise<Snapshot> {
    const type = await pathType(scope);
    const was =
      type === 'missing' ? 'missing' : type === 'dir' && (await readdir(scope)).length === 0 ? 'empty' : 'filled';
    const before: Snapshot['before'] = {};
    for (const file of await listFiles(scope)) {
      if ((await pathType(file)) === 'link') {
        before[file] = { hash: (await hashPath(file)) ?? '', backup: '' };
        continue;
      }
      const backup = join('backups', String(this.data.backupCount++));
      await copyFile(file, join(this.dir, backup));
      before[file] = { hash: (await hashPath(file)) ?? '', backup };
    }
    return { scope, was, before, after: null };
  }

  /** Undoes one group, or everything when no group is given. */
  async undo(group?: string): Promise<UndoReport> {
    const report: UndoReport = { restored: 0, removed: 0, leftAlone: [] };
    const mine = this.data.entries.filter((e) => group === undefined || e.group === group);
    for (const entry of mine.reverse()) {
      if (entry.kind === 'mkdir') {
        await rmdir(entry.path).catch(() => undefined); // only succeeds when empty
      } else {
        for (const s of [...entry.snapshots].reverse()) await this.undoSnapshot(s, report);
      }
      this.data.entries.splice(this.data.entries.indexOf(entry), 1);
      await this.save();
    }
    this.data.completedGroups = group === undefined ? [] : this.data.completedGroups.filter((g) => g !== group);
    await this.save();
    report.leftAlone = [...new Set(report.leftAlone)];
    return report;
  }

  /** Beside the journal and not in it, because the journal is removed after an undo. */
  private async saveCopy(file: string, report: UndoReport): Promise<void> {
    report.savedCopies ??= `${this.dir}-saved-${new Date().toISOString().replace(/\D/g, '')}`;
    const copy = join(report.savedCopies, relative(this.data.root, file));
    await mkdir(join(copy, '..'), { recursive: true, mode: 0o700 });
    await copyFile(file, copy);
  }

  private async undoSnapshot(s: Snapshot, report: UndoReport): Promise<void> {
    const kept = [...(await usersRepositories(s)), ...(await usersFolders(s))];
    report.leftAlone.push(...kept);
    const now = new Set(
      (await listFiles(s.scope)).filter((file) => !kept.some((git) => file.startsWith(`${git}${sep}`))),
    );
    // After a hard kill we do not know what the command wrote. Everything new in scope counts as ours,
    // but the user may have edited some of it since, so a copy is kept.
    if (s.after === null) {
      for (const file of now)
        if ((await pathType(file)) === 'file' && (await hashPath(file)) !== s.before[file]?.hash)
          await this.saveCopy(file, report);
    }
    const ours = async (file: string): Promise<boolean> =>
      s.after === null || ((await hashPath(file)) ?? undefined) === s.after[file];
    let edited = kept.length > 0;

    for (const file of now) {
      const old = s.before[file];
      if (old && (await hashPath(file)) === old.hash) continue;
      if (!(await ours(file))) {
        report.leftAlone.push(file);
        edited = true;
        continue;
      }
      if (old?.backup) {
        await copyFile(join(this.dir, old.backup), file);
        report.restored++;
      } else if (!old) {
        await rm(file, { force: true });
        report.removed++;
      }
    }
    for (const [file, old] of Object.entries(s.before)) {
      if (now.has(file) || !old.backup) continue;
      if (s.after !== null && s.after[file] !== undefined) {
        report.leftAlone.push(file); // the user deleted it after the run
        continue;
      }
      await ensureDir(join(file, '..'));
      await copyFile(join(this.dir, old.backup), file);
      report.restored++;
    }

    if (s.was === 'filled') return pruneEmpty(s.scope, false);
    if (edited) return pruneEmpty(s.scope, false);
    if (s.was === 'missing') return removeAll(s.scope);
    for (const child of await readdir(s.scope).catch(() => [])) await removeAll(join(s.scope, child));
  }
}

/** Where the undo data of the command before waits. */
const previous = (dir: string): string => `${dir}-previous`;

const hashFolder = async (path: string): Promise<string> =>
  hash(JSON.stringify(await Promise.all((await listFiles(path)).sort().map(async (f) => [f, await hashPath(f)]))));

/**
 * New .git folders that hold work of the user. Each is kept whole or not at all, because
 * history cannot be made again and half a repository is worth nothing.
 */
async function usersRepositories(s: Snapshot): Promise<string[]> {
  if (s.was === 'filled') return [];
  const found: string[] = [];
  for (const git of await gitFolders(s.scope)) {
    // After a hard kill we do not know who made it, but only the user commits.
    const changed =
      s.after === null
        ? (await listFiles(join(git, 'refs', 'heads'))).length > 0 ||
          (await pathType(join(git, 'packed-refs'))) === 'file'
        : s.repositories?.[git] !== (await hashFolder(git));
    if (changed) found.push(git);
  }
  return found;
}

/** In place of a hash, so it never matches one. */
const USERS = 'users';
const marked = (s: Snapshot): Record<string, string> =>
  Object.fromEntries(Object.entries(s.mixed ?? {}).filter(([, value]) => value === USERS));

/** The dist and vendor folders that changed after the command. Nobody can tell which files in one are the user's. */
async function usersFolders(s: Snapshot): Promise<string[]> {
  if (s.was === 'filled' || !s.mixed) return [];
  const now = await mixedFolders(s.scope);
  return Object.keys(now).filter((folder) => now[folder] !== s.mixed?.[folder]);
}

/** Windows does not remove a folder that a terminal or program is in. Such a folder is only emptied. */
async function removeAll(path: string): Promise<void> {
  try {
    await rm(path, { recursive: true, force: true });
  } catch (error) {
    if ((await pathType(path)) !== 'dir') throw error; // a file in use is still there
    for (const child of await readdir(path)) await removeAll(join(path, child));
    await rmdir(path).catch(() => undefined);
  }
}

/** Removes folders left empty by an undo. */
async function pruneEmpty(dir: string, removeSelf: boolean): Promise<void> {
  if ((await pathType(dir)) !== 'dir') return;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && !['node_modules', 'vendor', '.git'].includes(entry.name))
      await pruneEmpty(join(dir, entry.name), true);
  }
  if (removeSelf) await rmdir(dir).catch(() => undefined);
}
