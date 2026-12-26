import { basename, join } from 'node:path';
import type { AppContext, FrameworkAdapter, PlanContext } from '../../core/contracts/adapter.js';
import type { PatchResult } from '../../core/contracts/operations.js';
import { ensureLines } from '../../core/patch/lines.js';
import { originsInEnv } from '../../core/patch/origins.js';
import { addProperties } from '../../core/patch/properties.js';
import { edited } from '../../core/patch/result.js';
import { renderTemplate } from '../../core/template.js';
import { mavenCi } from '../_shared/ci.js';
import { addMavenPackages, JAVA_WORDS, javaRequirements, maven } from '../_shared/java.js';
import { pascal } from '../_shared/names.js';
import { springGenerators } from './generators.js';

const DEFAULT_PORT = 8080;
export const PROPERTIES = 'src/main/resources/application.properties';

/** Name for Maven, and a package that Java accepts. */
export function projectNames(folder: string): { artifact: string; pkg: string; cls: string } {
  const artifact =
    folder
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'app';
  const word = artifact.replaceAll('-', '');
  const cls = `${pascal(/^\d/.test(artifact) ? `app-${artifact}` : artifact)}Application`;
  // Spring has classes with these two names.
  const taken = cls === 'SpringApplication' || cls === 'SpringBootApplication';
  return {
    artifact,
    pkg: `com.example.${/^\d/.test(word) || JAVA_WORDS.has(word) ? `app${word}` : word}`,
    cls: taken ? 'MainApplication' : cls,
  };
}

/** The project's own values in pom.xml, without those of its parent. */
function pomNames(pom: string): { group: string; artifact: string } {
  const own = pom
    .replace(/<parent>[\s\S]*?<\/parent>/, '')
    .replace(/<(dependencies|dependencyManagement|build)>[\s\S]*/, '');
  return {
    group: /<groupId>([^<]+)</.exec(own)?.[1]?.trim() ?? 'com.example',
    artifact: /<artifactId>([^<]+)</.exec(own)?.[1]?.trim() ?? '',
  };
}

/** The package with the main class. Null when the code is not where its Maven names say. */
async function findPackage(ctx: PlanContext, dir: string): Promise<string | null> {
  const pom = await ctx.read(join(dir, 'pom.xml'));
  if (pom === null) return null;
  const { group, artifact } = pomNames(pom);
  const names = [
    artifact.replace(/[-_.]/g, ''),
    artifact.replaceAll('-', '_'),
    artifact.replaceAll('-', '.'),
    projectNames(artifact).pkg.slice('com.example.'.length),
  ];
  for (const pkg of [...names.map((n) => `${group}.${n}`), group])
    if (await ctx.exists(join(dir, 'src', 'main', 'java', ...pkg.split('.')))) return pkg;
  return null;
}
export const packageOf = async (ctx: AppContext): Promise<string> =>
  (await findPackage(ctx, ctx.appDir)) ?? projectNames(basename(ctx.appDir)).pkg;

const DEFAULT_ORIGINS = /(\$\{CORS_ORIGINS:)([^}]*)\}/;
export function allowOrigins(source: string, origins: string[]): PatchResult {
  const found = DEFAULT_ORIGINS.exec(source);
  if (!found)
    return {
      status: 'cannot-apply',
      reason: 'CorsConfig.java looks different than expected',
      manualStep: `Allow ${origins.join(' and ')} there.`,
    };
  const all = [...new Set([...(found[2] ?? '').split(','), ...origins].filter(Boolean))].join(',');
  return edited(
    source,
    source.replace(DEFAULT_ORIGINS, (_all, start: string) => `${start}${all}}`),
  );
}

export const spring: FrameworkAdapter = {
  id: 'spring',
  displayName: 'Spring Boot',
  ecosystem: 'java',
  sides: ['backend'],
  docsUrl: 'https://docs.spring.io/spring-boot/',
  testedWith: { 'spring-boot': '4.2' },
  defaultPort: DEFAULT_PORT,
  supportsModular: true,
  modulesDir: 'modules',

  roleFor: () => 'api',
  requirements: javaRequirements,

  // Spring Initializr is the official generator. curl and tar come with Windows, macOS and Linux.
  async scaffold({ appDir }) {
    const { artifact, pkg, cls } = projectNames(basename(appDir));
    const values = {
      type: 'maven-project',
      language: 'java',
      javaVersion: '17',
      groupId: 'com.example',
      artifactId: artifact,
      name: artifact,
      packageName: pkg,
      applicationName: cls,
      dependencies: 'web,validation',
    };
    const archive = join(appDir, 'starter.tgz');
    return [
      {
        kind: 'run',
        bin: 'curl',
        args: [
          '--fail',
          '--silent',
          '--show-error',
          '--location',
          '--retry',
          '2',
          '--create-dirs',
          '--output',
          archive,
          '--get',
          'https://start.spring.io/starter.tgz',
          ...Object.entries(values).flatMap(([k, v]) => ['--data', `${k}=${v}`]),
        ],
        cwd: join(appDir, '..'),
        touches: [appDir],
        expect: 'Spring Boot, Maven, Java 17 or newer',
        creates: [archive],
        failureHint: 'The project comes from https://start.spring.io. Check that you can open it in a browser.',
      },
      {
        kind: 'run',
        bin: 'tar',
        args: ['-xzf', 'starter.tgz'],
        cwd: appDir,
        touches: [appDir],
        creates: [join(appDir, 'pom.xml')],
      },
      { kind: 'remove', path: archive, reason: 'its files are unpacked' },
    ];
  },

  async normalize(ctx) {
    return [
      ensureLines(join(ctx.appDir, '.gitignore'), 'keep .env out of git', [
        '.env',
        '.env.*',
        '!.env.example',
        '.DS_Store',
      ]),
      {
        kind: 'patch',
        path: join(ctx.appDir, ...PROPERTIES.split('/')),
        label: `read .env and listen on port ${ctx.app.port ?? DEFAULT_PORT}`,
        createWith: '',
        apply: (current) =>
          addProperties(
            current,
            [
              ['spring.config.import', 'optional:file:.env[.properties]'],
              ['server.port', `\${PORT:${ctx.app.port ?? DEFAULT_PORT}}`],
            ],
            '.env is for development. Real environment variables win.',
          ),
      },
    ];
  },

  addPackages: addMavenPackages,
  dev: ({ app }) => ({ ...maven('spring-boot:run'), env: { PORT: String(app.port ?? DEFAULT_PORT) } }),
  // Maven downloads what is missing each time it runs.
  dependencies: async () => ({ installed: true, install: [maven().bin, 'compile'].join(' ') }),

  ci: mavenCi,
  async detect(ctx, dir) {
    const pom = await ctx.read(join(dir, 'pom.xml'));
    if (!pom?.includes('spring-boot') || !/spring-boot-starter-web(mvc)?</.test(pom)) return null;
    const settings = (await ctx.read(join(dir, ...PROPERTIES.split('/')))) ?? '';
    const port = /^server\.port\s*[=:]\s*(?:\$\{\w+:)?(\d+)/m.exec(settings)?.[1];
    const major = /<artifactId>spring-boot-starter-parent<\/artifactId>\s*<version>(\d+)/.exec(pom)?.[1];
    return {
      packageManager: 'maven',
      role: 'api',
      port: port ? Number(port) : DEFAULT_PORT,
      portFixed: !/^server\.port.*\bPORT\b/m.test(settings),
      warnings: [
        ...(major && major !== '4'
          ? [
              `uses Spring Boot ${major}. joinends is tested with Spring Boot 4, so check what "joinends add" and "joinends g" write.`,
            ]
          : []),
        ...((await ctx.exists(join(dir, 'mvnw')))
          ? []
          : ['has no Maven wrapper, which joinends uses to start it. Run "mvn wrapper:wrapper" there.']),
        ...((await findPackage(ctx, dir)) === null
          ? [
              'keeps its code in a package that does not match its groupId and artifactId in pom.xml, so generated files would land in the wrong place.',
            ]
          : []),
      ],
    };
  },

  asApi: {
    baseUrl: async ({ app }) => `http://localhost:${app.port ?? DEFAULT_PORT}`,
    async accept(ctx, origins) {
      const pkg = await packageOf(ctx);
      const at = (file: string): string => join(ctx.appDir, 'src', 'main', 'java', ...pkg.split('.'), file);
      return [
        {
          kind: 'write',
          path: at('ConnectionCheckController.java'),
          content: await renderTemplate('spring/ConnectionCheckController.java.ejs', { pkg }),
          ifExists: 'skip',
        },
        {
          kind: 'patch',
          path: at('CorsConfig.java'),
          label: `let ${origins.join(' and ')} call it`,
          createWith: await renderTemplate('spring/CorsConfig.java.ejs', { pkg }),
          apply: (current) => allowOrigins(current, origins),
        },
        originsInEnv(join(ctx.appDir, '.env.example'), origins),
      ];
    },
  },
  /** Recipes say "app/" for the folder of the main class. */
  mapPath: async (ctx, path) =>
    path.startsWith('app/') ? `src/main/java/${(await packageOf(ctx)).replaceAll('.', '/')}/${path.slice(4)}` : path,
  templateData: async (ctx) => ({ pkg: await packageOf(ctx) }),
  generators: springGenerators,
};
