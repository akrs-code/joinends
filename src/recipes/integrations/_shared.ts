import type { RecipeInput } from '../../core/contracts/recipe.js';

type Implementation = RecipeInput['implementations'][number];
export type EnvVars = NonNullable<Implementation['env']>;

/** The Node.js frameworks whose server code can share one file. NestJS has modules of its own. */
export const NODE = ['nextjs', 'nuxt', 'sveltekit', 'express'];

/** What the implementations for one service have in common. */
export interface Service {
  id: string;
  /** Class name of the NestJS module and service, without the ending. */
  name: string;
  env: EnvVars;
  verifiedOn: string;
}

/** One file for all Node.js frameworks, in the folder each of them keeps server code in. */
export const nodeServers = (service: Service, packages: string[], use: string, docsUrl: string): Implementation[] =>
  NODE.map((framework) => ({
    id: `${framework}-${service.id}`,
    target: { ecosystem: 'js', frameworks: [framework] },
    packages: { runtime: [...packages, ...(framework === 'nextjs' ? ['server-only'] : [])] },
    files: [{ template: `${service.id}/node.ts.ejs`, to: `src/integrations/${service.id}/index.ts` }],
    env: service.env,
    nextSteps: [
      `Copy the keys into .env, then import { ${use} } from <%= src %>integrations/${service.id} in server code.`,
    ],
    docsUrl,
    verifiedOn: service.verifiedOn,
  }));

export const nestServer = (service: Service, packages: string[], docsUrl: string): Implementation => ({
  id: `nestjs-${service.id}`,
  target: { ecosystem: 'js', frameworks: ['nestjs'] },
  packages: { runtime: [...packages, '@nestjs/config@^12'] },
  files: ['module', 'service'].map((part) => ({
    template: `${service.id}/nest-${part}.ts.ejs`,
    to: `src/integrations/${service.id}/${service.id}.${part}.ts`,
  })),
  env: service.env,
  patches: [
    {
      type: 'nest-module',
      file: 'src/app.module.ts',
      array: 'imports',
      symbol: `${service.name}Module`,
      from: `./integrations/${service.id}/${service.id}.module`,
    },
  ],
  nextSteps: [
    `Copy the keys into .env. Import ${service.name}Module where you need it, then ask for ${service.name}Service in a constructor.`,
  ],
  docsUrl,
  verifiedOn: service.verifiedOn,
});

/** Django and FastAPI. */
export const pythonServers = (
  service: Service,
  packages: string[],
  file: string,
  use: string,
  docsUrl: string,
): Implementation[] =>
  [
    { framework: 'django', dir: '', prefix: '', loader: 'django-environ>=0.14,<1' },
    { framework: 'fastapi', dir: 'app/', prefix: '<%= pkg %>', loader: 'python-dotenv>=1,<2' },
  ].map(({ framework, dir, prefix, loader }) => ({
    id: `${framework}-${service.id}`,
    target: { ecosystem: 'python', frameworks: [framework] },
    packages: { runtime: [...packages, loader] },
    files: [
      { template: 'django/empty.py.ejs', to: `${dir}integrations/__init__.py` },
      { template: `${service.id}/python.py.ejs`, to: `${dir}integrations/${file}.py` },
    ],
    env: service.env,
    nextSteps: [`Copy the keys into .env, then use "from ${prefix}integrations.${file} import ${use}".`],
    docsUrl,
    verifiedOn: service.verifiedOn,
  }));
