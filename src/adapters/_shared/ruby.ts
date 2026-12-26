import { join } from 'node:path';
import type { AppContext, PackageRequest, RuntimeRequirement } from '../../core/contracts/adapter.js';
import type { Operation } from '../../core/contracts/operations.js';

const rubyInstall: RuntimeRequirement['installHint'] = {
  win32: { text: 'Install "Ruby+Devkit" with RubyInstaller', url: 'https://rubyinstaller.org/downloads/' },
  darwin: {
    text: 'brew install ruby, or use a version manager',
    url: 'https://www.ruby-lang.org/en/documentation/installation/',
  },
  linux: {
    text: 'Install Ruby with a version manager such as mise or rbenv',
    url: 'https://www.ruby-lang.org/en/documentation/installation/',
  },
};

export function rubyRequirements(range: string): RuntimeRequirement[] {
  return [
    {
      bin: 'ruby',
      versionArgs: ['--version'],
      parseVersion: (out) => /ruby (\d+\.\d+\.\d+)/.exec(out)?.[1] ?? null,
      range,
      installHint: rubyInstall,
    },
    {
      bin: 'bundle',
      versionArgs: ['--version'],
      parseVersion: (out) => /\d+\.\d+\.\d+/.exec(out)?.[0] ?? null,
      range: '>=2.4',
      installHint: rubyInstall,
    },
  ];
}

/** Specs look like "mongoid:~> 9.1". Bundler takes one version per command, so each gem is its own command. */
export async function addGems(ctx: AppContext, req: PackageRequest): Promise<Operation[]> {
  const gemfile = (await ctx.read(join(ctx.appDir, 'Gemfile'))) ?? '';
  const add = (spec: string, dev: boolean): Operation[] => {
    const [name = spec, version] = spec.split(/:(.*)/s);
    if (new RegExp(`^\\s*gem ["']${name}["']`, 'm').test(gemfile)) return [];
    return [
      {
        kind: 'run',
        bin: 'bundle',
        args: [
          'add',
          name,
          ...(version ? ['--version', version] : []),
          ...(dev ? ['--group', 'development, test'] : []),
        ],
        cwd: ctx.appDir,
        touches: ['Gemfile', 'Gemfile.lock'].map((f) => join(ctx.appDir, f)),
        installs: true,
      },
    ];
  };
  return [...req.runtime.flatMap((s) => add(s, false)), ...req.dev.flatMap((s) => add(s, true))];
}
