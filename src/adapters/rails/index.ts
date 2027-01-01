import { basename, dirname, join } from 'node:path';
import type { AppContext, FrameworkAdapter, RuntimeRequirement } from '../../core/contracts/adapter.js';
import type { Operation, PatchResult } from '../../core/contracts/operations.js';
import { ensureLines } from '../../core/patch/lines.js';
import { addOrigins, originsInEnv } from '../../core/patch/origins.js';
import { edited } from '../../core/patch/result.js';
import { rubyCi } from '../_shared/ci.js';
import { addGems, rubyRequirements } from '../_shared/ruby.js';
import { railsGenerators } from './generators.js';

const railsRequirement: RuntimeRequirement = {
  bin: 'rails',
  versionArgs: ['--version'],
  parseVersion: (out) => /Rails (\d+\.\d+\.\d+)/.exec(out)?.[1] ?? null,
  range: '>=8.1 <9',
  installHint: {
    win32: { text: 'gem install rails', url: 'https://guides.rubyonrails.org/install_ruby_on_rails.html' },
    darwin: { text: 'gem install rails', url: 'https://guides.rubyonrails.org/install_ruby_on_rails.html' },
    linux: { text: 'gem install rails', url: 'https://guides.rubyonrails.org/install_ruby_on_rails.html' },
  },
};

/** Reads .env in development and tests, which Rails does not do by itself. */
export const DOTENV = 'dotenv-rails:~> 3.1';

/** Windows cannot start bin/rails, so Ruby is called directly. */
export const railsCommand = (args: string[]): { bin: string; args: string[] } => ({
  bin: 'ruby',
  args: ['bin/rails', ...args],
});

/** An app created with --no-install cannot run Rails commands yet. A folder that is not there is a dry run. */
export const needsInstall = async (ctx: AppContext): Promise<boolean> =>
  (await ctx.exists(join(ctx.appDir, 'Gemfile'))) && !(await ctx.exists(join(ctx.appDir, 'Gemfile.lock')));

export function allowOrigins(source: string, origins: string[]): PatchResult {
  const extended = addOrigins(source, origins);
  if (extended !== null) return edited(source, extended);
  if (source.split('\n').some((l) => l.trim() !== '' && !l.trim().startsWith('#'))) {
    return {
      status: 'cannot-apply',
      reason: 'CORS is already set up there',
      manualStep: `Make sure "origins" includes ${origins.join(' and ')}.`,
    };
  }
  const code = `Rails.application.config.middleware.insert_before 0, Rack::Cors do
  allow do
    origins(*ENV.fetch("CORS_ORIGINS", "${origins.join(',')}").split(",").map(&:strip))
    resource "*", headers: :any, methods: [ :get, :post, :put, :patch, :delete, :options, :head ]
  end
end
`;
  return { status: 'changed', content: source.trim() === '' ? code : `${source.trimEnd()}\n\n${code}` };
}

export function addRoute(source: string, route: string): PatchResult {
  if (source.includes(route)) return { status: 'already-applied' };
  const start = /^Rails\.application\.routes\.draw do\n/m.exec(source);
  if (!start)
    return {
      status: 'cannot-apply',
      reason: 'routes.rb looks different than expected',
      manualStep: `Add this route:\n${route}`,
    };
  const at = start.index + start[0].length;
  return { status: 'changed', content: `${source.slice(0, at)}  ${route}\n${source.slice(at)}` };
}

/** Names Rails refuses, because a class with that name exists. For rarer ones its own message explains the problem. */
const RESERVED = /^(application|destroy|plugin|runner|test|rails|set|data|file|process|module|object|string|time)$/;

export const rails: FrameworkAdapter = {
  id: 'rails',
  displayName: 'Ruby on Rails',
  ecosystem: 'ruby',
  sides: ['backend'],
  docsUrl: 'https://guides.rubyonrails.org',
  testedWith: { rails: '8.1' },
  defaultPort: 3000,
  supportsModular: false,

  roleFor: ({ hasSeparateFrontend }) => (hasSeparateFrontend ? 'api' : 'fullstack'),
  requirements: () => [...rubyRequirements('>=3.2'), railsRequirement],

  async scaffold({ appDir, app }, { install }) {
    return [
      {
        kind: 'run',
        bin: 'rails',
        // CI files inside an app folder would never run, and Kamal is a choice about hosting.
        args: [
          'new',
          basename(appDir),
          ...(RESERVED.test(basename(appDir)) ? [`--name=${basename(appDir)}-app`] : []),
          ...(app.role === 'api' ? ['--api'] : []),
          '--skip-git',
          '--skip-ci',
          '--skip-kamal',
          ...(install ? [] : ['--skip-bundle']),
        ],
        cwd: dirname(appDir),
        touches: [appDir],
        expect: `Rails${app.role === 'api' ? ' in API mode' : ''} with its default SQLite database`,
        creates: [join(appDir, 'config', 'routes.rb')],
      },
    ];
  },

  async normalize(ctx) {
    return [
      // --skip-git also skips .gitignore, and Rails has just written a key that decrypts its credentials.
      ensureLines(join(ctx.appDir, '.gitignore'), 'ignore local files and secrets', [
        '/.bundle',
        '/config/*.key',
        '/log/*',
        '/tmp/*',
        '/storage/*',
        '/public/assets',
        '/coverage/',
        '.env',
        '.env.*',
        '!.env.example',
        '.DS_Store',
      ]),
      ...(await addGems(ctx, { runtime: [], dev: [DOTENV] })),
    ];
  },

  addPackages: addGems,
  dev: ({ app }) => railsCommand(['server', '-p', String(app.port ?? 3000)]),
  async dependencies(ctx) {
    return { installed: await ctx.exists(join(ctx.appDir, 'Gemfile.lock')), install: 'bundle install' };
  },

  ci: rubyCi,
  async detect(ctx, dir) {
    if (!(await ctx.exists(join(dir, 'bin', 'rails')))) return null;
    const version = /^\s*gem ["']rails["'](?:,\s*["'][^"'\d]*(\d+)\.(\d+))?/m.exec(
      (await ctx.read(join(dir, 'Gemfile'))) ?? '',
    );
    if (!version) return null;
    const api = /^\s*config\.api_only = true/m.test((await ctx.read(join(dir, 'config', 'application.rb'))) ?? '');
    const tested = version[1] === undefined || version[1] === '8';
    return {
      packageManager: 'bundler',
      role: api ? 'api' : 'fullstack',
      port: 3000,
      portFixed: false,
      warnings: tested
        ? []
        : [`uses Rails ${version[1]}. joinends is tested with Rails 8.1, so check what "joinends add" installs.`],
    };
  },

  asApi: {
    baseUrl: async ({ app }) => `http://localhost:${app.port ?? 3000}`,
    async accept(ctx, origins): Promise<Operation[]> {
      const at = (path: string): string => join(ctx.appDir, ...path.split('/'));
      return [
        ...(await addGems(ctx, { runtime: ['rack-cors:~> 3.0'], dev: [DOTENV] })),
        {
          kind: 'patch',
          path: at('config/initializers/cors.rb'),
          label: `let ${origins.join(' and ')} call it`,
          createWith: '',
          apply: (current) => allowOrigins(current, origins),
        },
        {
          kind: 'patch',
          path: at('config/routes.rb'),
          label: 'add /connection-check',
          apply: (current) =>
            addRoute(
              current,
              `get "connection-check", to: ->(_env) { [ 200, { "content-type" => "application/json" }, [ '{"status":"ok"}' ] ] }`,
            ),
        },
        originsInEnv(at('.env.example'), origins),
      ];
    },
  },
  templateData: async (ctx) => ({ database: basename(ctx.appDir).replaceAll('-', '_') }),
  generators: railsGenerators,
};
