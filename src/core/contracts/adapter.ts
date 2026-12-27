import type { GeneratorStrategy } from './generator.js';
import type { App, Ecosystem, Manifest, PackageManager, Role } from './manifest.js';
import type { Operation } from './operations.js';

export type Platform = 'win32' | 'darwin' | 'linux';

export interface RuntimeRequirement {
  bin: string;
  versionArgs: string[];
  parseVersion(output: string): string | null;
  /** semver range */
  range: string;
  installHint: Record<Platform, { text: string; url: string }>;
  /** Extra modules the runtime must have, e.g. PHP extensions listed by `php -m`. */
  modules?: { args: string[]; required: string[] };
}

/** Read-only view given to adapters and recipes. There is no write method here on purpose. */
export interface PlanContext {
  /** Absolute path of the repo root. */
  root: string;
  manifest: Manifest;
  read(absolutePath: string): Promise<string | null>;
  exists(absolutePath: string): Promise<boolean>;
}
export interface AppContext extends PlanContext {
  app: App;
  /** Absolute path of the app. */
  appDir: string;
}

/** A step of a GitHub Actions job. Commands run in the app's folder, unless `folder` says otherwise. */
export interface CiStep {
  name?: string;
  uses?: string;
  with?: Record<string, string>;
  run?: string;
  /** Relative to the project root. */
  folder?: string;
}

export interface FrameworkAdapter {
  readonly id: string;
  readonly displayName: string;
  readonly ecosystem: Ecosystem;
  /** Which questions of `init` list this framework. */
  readonly sides: readonly ('frontend' | 'backend')[];
  readonly docsUrl: string;
  /** Upstream CLI versions this adapter is tested against. */
  readonly testedWith: Record<string, string>;
  readonly clientEnvPrefix?: string;
  readonly defaultPort: number;
  readonly supportsModular: boolean;
  readonly modulesDir?: string;
  /** Its code runs on the user's device, so it must never hold a database password. */
  readonly clientOnly?: boolean;

  /** The role this framework plays, given whether another app is the frontend. */
  roleFor(opts: { side: 'frontend' | 'backend'; hasSeparateFrontend: boolean }): Role;
  requirements(packageManager: PackageManager): RuntimeRequirement[];
  /** Runs the official CLI. The target folder does not exist yet. */
  scaffold(ctx: AppContext, opts: { install: boolean }): Promise<Operation[]>;
  /** Installs dependencies and repairs what the official CLI leaves behind. */
  normalize(ctx: AppContext, opts: { install: boolean }): Promise<Operation[]>;
  addPackages(ctx: AppContext, packages: PackageRequest): Promise<Operation[]>;
  /** Starts the development server on the app's port. */
  dev(ctx: AppContext): { bin: string; args: string[]; env?: Record<string, string> };
  /** The "dev" script Turborepo runs, for apps that need one with another name or port. */
  devScript?(ctx: AppContext): string;
  /** Whether the app's dependencies are installed, and the command that installs them. */
  dependencies(ctx: AppContext): Promise<{ installed: boolean; install: string }>;
  /** Installs the app on a clean Linux machine and runs its tests, for `joinends add ci`. */
  ci(ctx: AppContext, opts: { extensions: string[] }): Promise<CiStep[]>;
  /** Recognises an existing app in a folder, for `joinends adopt`. */
  detect(ctx: PlanContext, dir: string): Promise<DetectedApp | null>;
  /** What an existing app needs before the generators work in it. */
  adopt?(ctx: AppContext): Promise<Operation[]>;
  /** Present when other apps can call this one. */
  readonly asApi?: {
    /** Where its routes start, without a trailing slash. */
    baseUrl(ctx: AppContext): Promise<string>;
    /** What the user must do before this app can be connected, or null when it is ready. */
    missing?(ctx: AppContext): Promise<string | null>;
    /** Lets browsers on these origins call it, and adds GET /connection-check. */
    accept(ctx: AppContext, origins: string[]): Promise<Operation[]>;
  };
  /** Present when this app can call an API from the browser. */
  readonly asClient?: {
    use(ctx: AppContext, apiUrl: string): Promise<Operation[]>;
    /** The address its code calls during development, or null when it was never connected. */
    address(ctx: AppContext): Promise<ClientAddress | null>;
  };
  /** Skill installers that ship with the framework, by the name used in `joinends skill add native:<name>`. */
  readonly nativeSkills?: Record<string, NativeSkill>;
  /** Recipes assume the default layout; this moves their paths for apps laid out differently. */
  mapPath?(ctx: AppContext, path: string): Promise<string>;
  /** For frameworks where server code only sees variables that a file lists. */
  listEnv?(appDir: string, keys: string[]): Operation[];
  /** Values recipe templates and generators can use, e.g. the import extension. */
  templateData(ctx: AppContext): Promise<Record<string, string>>;
  readonly generators: readonly GeneratorStrategy[];
}

export interface ClientAddress {
  url: string;
  /** Where that value is set: a file of the app, or a variable of the shell. */
  from: string;
  /** The variable that holds it, when there is one. */
  key?: string;
  /** What .env.example says, which other people copy. */
  example?: string;
}

export interface DetectedApp {
  packageManager: PackageManager;
  role: Role;
  port: number;
  /** The port is written in the app's code, so the start command cannot change it. */
  portFixed: boolean;
  warnings: string[];
}

export interface PackageRequest {
  runtime: string[];
  dev: string[];
  /** Packages whose install scripts must run (pnpm blocks them by default). */
  allowBuilds?: string[];
}

export interface NativeSkill {
  add(ctx: AppContext): Promise<Operation[]>;
  update(ctx: AppContext): Promise<Operation[]>;
}
