import { join } from 'node:path';
import { appContext } from '../core/context.js';
import type { CiStep, PlanContext } from '../core/contracts/adapter.js';
import type { App } from '../core/contracts/manifest.js';
import type { Operation } from '../core/contracts/operations.js';
import { refreshed } from '../core/manifest/store.js';
import { replaceManagedBlock } from '../core/patch/anchor.js';
import type { Registry } from '../core/registry.js';
import { fillLogin, servers } from '../recipes/db/local.js';

export const WORKFLOW = '.github/workflows/tests.yml';

/** Quotes a value only when YAML would read it as something else. */
const yaml = (value: string): string =>
  /^[A-Za-z./][\w ./@-]*$/.test(value) && !/^(true|false|yes|no|on|off|null)$/i.test(value)
    ? value
    : JSON.stringify(value);
const pairs = (values: Record<string, string>, indent: string): string[] =>
  Object.entries(values).map(([k, v]) => `${indent}${k}: ${yaml(v)}`);

function stepLines(step: CiStep): string[] {
  const lines = [
    ...(step.name ? [`name: ${yaml(step.name)}`] : []),
    ...(step.uses ? [`uses: ${step.uses}`] : []),
    ...(step.with ? ['with:', ...pairs(step.with, '  ')] : []),
    ...(step.run ? [`run: ${yaml(step.run)}`] : []),
    ...(step.folder ? [`working-directory: ${yaml(step.folder)}`] : []),
  ];
  return lines.map((l, i) => `      ${i === 0 ? '- ' : '  '}${l}`);
}

async function job(ctx: PlanContext, registry: Registry, app: App): Promise<string[]> {
  const adapter = registry.adapter(app.framework);
  const at = appContext(ctx, app);
  const databases = Object.keys(app.recipes).filter((id) => id.startsWith('db:') && registry.recipes.has(id));
  const implementations = databases.map((id) => ({ id, impl: registry.implementation(registry.recipe(id), app) }));
  const services = databases.flatMap((id) => servers[id] ?? []);
  const env = Object.fromEntries(
    implementations.flatMap(({ id, impl }) =>
      impl.env.map((v) => [v.key, servers[id] ? fillLogin(id, v.key, v.placeholder) : v.placeholder]),
    ),
  );
  const extensions = Object.keys(app.recipes).flatMap((id) =>
    registry.recipes.has(id) ? registry.implementation(registry.recipe(id), app).requires : [],
  );
  const steps: CiStep[] = [
    { uses: 'actions/checkout@v7' },
    ...((await ctx.exists(join(at.appDir, '.env.example'))) ? [{ run: 'cp .env.example .env' }] : []),
    ...(await adapter.ci(at, { extensions: [...new Set(extensions)] })),
  ];
  return [
    `  ${app.id}:`,
    `    name: ${yaml(`${app.id} (${adapter.displayName})`)}`,
    '    runs-on: ubuntu-latest',
    '    timeout-minutes: 20',
    ...(app.path === '.' ? [] : ['    defaults:', '      run:', `        working-directory: ${yaml(app.path)}`]),
    ...(services.length > 0 ? ['    services:'] : []),
    ...services.flatMap((s) => [
      `      ${s.name}:`,
      `        image: ${s.image}`,
      '        ports:',
      `          - "${s.port}:${s.port}"`,
      ...(Object.keys(s.environment).length > 0 ? ['        env:', ...pairs(s.environment, '          ')] : []),
      `        options: --health-cmd ${JSON.stringify(s.health.replaceAll('"', "'"))} --health-interval 5s --health-timeout 5s --health-retries 20`,
    ]),
    ...(Object.keys(env).length > 0
      ? [
          '    env:',
          ...(services.length > 0
            ? ['      # This database exists only while the tests run, so its login is not a secret.']
            : []),
          ...pairs(env, '      '),
        ]
      : []),
    '    steps:',
    ...steps.flatMap(stepLines),
  ];
}

/** A GitHub Actions workflow with one job per app. */
export async function ciOperations(ctx: PlanContext, registry: Registry): Promise<Operation[]> {
  if (!ctx.manifest.layout.ci) return [];
  const body = (jobs: string[][]): string =>
    [
      '# Made by "joinends add ci". Run that again after you add an app or a test script.',
      'name: Tests',
      '',
      'on:',
      '  push:',
      '  pull_request:',
      '',
      'permissions:',
      '  contents: read',
      '',
      'concurrency:',
      '  group: tests-${{ github.event_name }}-${{ github.ref }}',
      '  cancel-in-progress: true',
      '',
      'jobs:',
      ...jobs
        .map((j) => j.join('\n'))
        .join('\n\n')
        .split('\n'),
    ].join('\n');
  const operations: Operation[] = [
    {
      kind: 'patch',
      path: join(ctx.root, ...WORKFLOW.split('/')),
      label: 'run the tests on GitHub',
      createWith: '',
      async apply(current) {
        const now = await refreshed(ctx);
        return replaceManagedBlock(
          current,
          body(await Promise.all(now.manifest.apps.map((app) => job(now, registry, app)))),
          { addIfMissing: true, comment: '#' },
        );
      },
    },
  ];
  operations.push({
    kind: 'note',
    level: 'todo',
    text: `Push this project to GitHub. The tests run on every push and pull request, and you find the results in the repository's "Actions" tab.`,
  });
  for (const app of ctx.manifest.apps.filter((a) => a.ecosystem === 'ruby')) {
    const { appDir } = appContext(ctx, app);
    const lock = join(appDir, 'Gemfile.lock');
    const platforms = /^PLATFORMS\n((?: {2}.+\n)+)/m.exec((await ctx.read(lock)) ?? '')?.[1];
    // Written on Windows or a Mac, the lockfile leaves out the gems that Linux needs.
    if (platforms && !/x86_64-linux/.test(platforms))
      operations.push({
        kind: 'run',
        bin: 'bundle',
        args: ['lock', '--add-platform', 'x86_64-linux'],
        cwd: appDir,
        touches: [lock],
      });
  }
  return operations;
}
