import { join } from 'node:path';
import type { AppContext, PackageRequest, RuntimeRequirement } from '../../core/contracts/adapter.js';
import type { Operation } from '../../core/contracts/operations.js';

export function phpRequirements(range: string, extensions: string[]): RuntimeRequirement[] {
  return [
    {
      bin: 'php',
      versionArgs: ['-v'],
      parseVersion: (out) => /PHP (\d+\.\d+\.\d+)/.exec(out)?.[1] ?? null,
      range,
      modules: { args: ['-m'], required: extensions },
      installHint: {
        win32: { text: 'Install Laravel Herd, or PHP from windows.php.net', url: 'https://herd.laravel.com/windows' },
        darwin: { text: 'brew install php, or install Laravel Herd', url: 'https://herd.laravel.com' },
        linux: {
          text: 'Install php-cli with your package manager',
          url: 'https://www.php.net/manual/en/install.unix.php',
        },
      },
    },
    {
      bin: 'composer',
      versionArgs: ['--version', '--no-ansi'],
      parseVersion: (out) => /Composer version (\d+\.\d+\.\d+)/.exec(out)?.[1] ?? null,
      range: '>=2.2',
      installHint: {
        win32: { text: 'Run Composer-Setup.exe', url: 'https://getcomposer.org/doc/00-intro.md#installation-windows' },
        darwin: { text: 'brew install composer', url: 'https://getcomposer.org/download/' },
        linux: { text: 'Follow the command-line installer', url: 'https://getcomposer.org/download/' },
      },
    },
  ];
}

export async function addComposerPackages(ctx: AppContext, req: PackageRequest): Promise<Operation[]> {
  const text = await ctx.read(join(ctx.appDir, 'composer.json'));
  const json = (text ? JSON.parse(text) : {}) as {
    require?: Record<string, string>;
    'require-dev'?: Record<string, string>;
  };
  const present = new Set([...Object.keys(json.require ?? {}), ...Object.keys(json['require-dev'] ?? {})]);
  const add = (specs: string[], dev: boolean): Operation[] => {
    const missing = specs.filter((s) => !present.has(s.replace(/:.*$/, '')));
    if (missing.length === 0) return [];
    return [
      {
        kind: 'run',
        bin: 'composer',
        args: ['require', ...(dev ? ['--dev'] : []), '--no-interaction', ...missing],
        cwd: ctx.appDir,
        touches: ['composer.json', 'composer.lock'].map((f) => join(ctx.appDir, f)),
        installs: true,
      },
    ];
  };
  return [...add(req.runtime, false), ...add(req.dev, true)];
}

export async function phpDependencies(ctx: AppContext): Promise<{ installed: boolean; install: string }> {
  return { installed: await ctx.exists(join(ctx.appDir, 'vendor', 'autoload.php')), install: 'composer install' };
}

/** Names a class cannot have, in lower case because PHP ignores capitals. */
export const PHP_WORDS = new Set(
  'abstract and array as break callable case catch class clone const continue declare default die do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile eval exit extends false final finally float fn for foreach function global goto if implements include instanceof insteadof int interface isset iterable list match mixed namespace never new null object or parent print private protected public readonly require return self static string switch throw trait true try unset use var void while xor yield bool'.split(
    ' ',
  ),
);
