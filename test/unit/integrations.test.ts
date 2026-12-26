import { describe, expect, it } from 'vitest';
import { adapters } from '../../src/adapters/index.js';
import type { PatchResult } from '../../src/core/contracts/operations.js';
import { RecipeSchema } from '../../src/core/contracts/recipe.js';
import { recipes } from '../../src/recipes/index.js';
import * as sentry from '../../src/recipes/integrations/sentry-patches.js';

/** Applies an edit, and checks that a second run finds nothing to do. */
const once = (source: string, edit: (s: string) => PatchResult): string => {
  const result = edit(source);
  if (result.status !== 'changed') throw new Error(result.status);
  expect(edit(result.content).status).toBe('already-applied');
  return result.content;
};

describe('integrations', () => {
  const clients = adapters.filter((a) => a.clientOnly || ['react', 'vue'].includes(a.id)).map((a) => a.id);
  const frameworks = (id: string): string[] =>
    (recipes.find((r) => r.id === id)?.implementations ?? []).flatMap((i) => i.target.frameworks ?? []).sort();
  const all = adapters.map((a) => a.id).sort();

  it('cover every framework that can use them', () => {
    for (const id of ['cloudinary', 'stripe', 'sentry']) expect(frameworks(id), id).toEqual(all);
    for (const id of ['s3', 'resend']) expect(frameworks(id), id).toEqual(all.filter((f) => !clients.includes(f)));
  });

  it('never ask a browser app for a secret', () => {
    for (const { implementations, ...recipe } of recipes.map((r) =>
      RecipeSchema.parse(Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'hooks'))),
    )) {
      if (recipe.kind !== 'integration') continue;
      for (const i of implementations.filter((x) => x.target.frameworks?.some((f) => clients.includes(f)))) {
        expect(
          i.env.filter((v) => v.secret || /SECRET|API_KEY/.test(v.key)),
          i.id,
        ).toEqual([]);
      }
    }
  });
});

describe('Sentry', () => {
  it('goes above all other imports, below directives', () => {
    expect(once("import { a } from 'a';\n", (s) => sentry.importFirst(s, './x'))).toBe(
      "import './x';\nimport { a } from 'a';\n",
    );
    expect(once("'use client'\n\nimport a from 'a'\n", (s) => sentry.importFirst(s, './x'))).toBe(
      "'use client'\n\nimport './x'\nimport a from 'a'\n",
    );
  });

  it('starts right after a Vue app is created', () => {
    const next = once(
      "import { createApp } from 'vue'\nimport App from './App.vue'\n\nconst app = createApp(App)\n\napp.mount('#app')\n",
      sentry.vueMain,
    );
    expect(next).toContain(
      "import App from './App.vue'\nimport { startSentry } from './integrations/sentry'\n\nconst app = createApp(App)\nstartSentry(app)\n",
    );
    expect(sentry.vueMain("createApp(App).mount('#app')\n").status).toBe('cannot-apply');
  });

  it('wraps the settings of Next.js', () => {
    expect(
      once(
        'import type { NextConfig } from "next";\n\nconst c: NextConfig = {};\n\nexport default c;\n',
        sentry.nextConfig,
      ),
    ).toBe(
      'import { withSentryConfig } from "@sentry/nextjs/config";\nimport type { NextConfig } from "next";\n\nconst c: NextConfig = {};\n\nexport default withSentryConfig(c, { silent: !process.env.CI });\n',
    );
    expect(sentry.nextConfig('export default {};\n').status).toBe('cannot-apply');
  });

  it('adds the Nuxt module and keeps other settings', () => {
    const next = once(
      "export default defineNuxtConfig({\n  modules: ['@nuxt/image'],\n  runtimeConfig: {\n    public: { apiUrl: 'x' },\n  },\n})\n",
      sentry.nuxtConfig,
    );
    expect(next).toContain("modules: ['@nuxt/image', '@sentry/nuxt/module']");
    expect(next).toContain("public: { apiUrl: 'x', sentryDsn: '' }");
    expect(
      once('export default defineNuxtConfig({\n  devtools: { enabled: true },\n})\n', sentry.nuxtConfig),
    ).toContain("modules: ['@sentry/nuxt/module']");
    expect(sentry.nuxtConfig('export default config\n').status).toBe('cannot-apply');
  });

  it('puts its plugin first in SvelteKit', () => {
    const next = once(
      "import { defineConfig } from 'vite';\n\nexport default defineConfig({\n\tplugins: [\n\t\tsveltekit()\n\t]\n});\n",
      sentry.svelteConfig,
    );
    expect(next).toContain('\tplugins: [\n\t\tsentrySvelteKit({ autoUploadSourceMaps: false }),\n\t\tsveltekit()\n\t]');
    expect(next).toContain("import { sentrySvelteKit } from '@sentry/sveltekit/vite';");
  });

  it('adds a global filter to NestJS', () => {
    const next = once(
      "import { Module } from '@nestjs/common';\n\n@Module({ providers: [A] })\nexport class AppModule {}\n",
      sentry.nestModule,
    );
    expect(next).toContain('SentryModule.forRoot()');
    expect(next).toContain('providers: [A, { provide: APP_FILTER, useClass: SentryGlobalFilter }]');
  });

  it('reports 500s in Express', () => {
    const next = once(
      'const h = (error, res) => {\n  if (status >= 500) console.error(error);\n};\n',
      sentry.expressApp,
    );
    expect(next).toContain('  if (status >= 500) {\n    console.error(error);\n    captureException(error);\n  }\n');
    expect(sentry.expressApp('const app = express();\n').status).toBe('cannot-apply');
  });

  it('hooks into the exceptions of Laravel', () => {
    const next = once(
      '<?php\n\nuse Illuminate\\Foundation\\Application;\n\nreturn Application::configure()\n    ->withExceptions(function (Exceptions $exceptions): void {\n        //\n    })->create();\n',
      sentry.laravelApp,
    );
    expect(next).toContain('use Sentry\\Laravel\\Integration;\n');
    expect(next).toContain('void {\n        Integration::handles($exceptions);\n    })');
  });

  it('starts in Python before the app', () => {
    expect(once('from fastapi import FastAPI\n\napp = FastAPI()\n', (s) => sentry.fastapiMain(s, 'app.'))).toBe(
      'from fastapi import FastAPI\nfrom app.integrations.sentry import start_sentry\n\nstart_sentry()\n\napp = FastAPI()\n',
    );
    expect(sentry.fastapiMain('x = 1\n', 'app.').status).toBe('cannot-apply');
  });

  it('starts in Go and wraps the server, whatever wraps it already', () => {
    const main = (handler: string): string =>
      `package main\n\nimport (\n\t"net/http"\n)\n\nfunc run() error {\n\t// joinends:setup\n\n\tserver := &http.Server{\n\t\tHandler:           ${handler},\n\t}\n\treturn server.ListenAndServe()\n}\n`;
    const next = once(main('allowOrigins(mux)'), (s) => sentry.goMain(s, 'example.com/x'));
    expect(next).toContain('sentry.Handler(allowOrigins(mux)),\n');
    expect(next).toContain('\tdefer stopSentry()\n\t// joinends:setup');
    expect(next).toContain('"example.com/x/internal/integrations/sentry"');
    expect(
      once(
        'package main\n\nfunc main() {\n\t// joinends:setup\n\tlog.Fatal(http.ListenAndServe(":80", mux))\n}\n',
        (s) => sentry.goMain(s, 'x'),
      ),
    ).toContain('ListenAndServe(":80", sentry.Handler(mux)))');
  });

  it('reports what web.Fail answers', () => {
    expect(
      once(
        'package web\n\nfunc Fail(w http.ResponseWriter, r *http.Request, err error) {\n\tlog.Printf("%v", err)\n}\n',
        (s) => sentry.goFail(s, 'x'),
      ),
    ).toContain('\tlog.Printf("%v", err)\n\tsentry.Capture(r, err)\n}');
  });
});
