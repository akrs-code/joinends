import { describe, expect, it } from 'vitest';
import { environmentValue, useEnvironments } from '../../src/adapters/angular/index.js';
import { addTable } from '../../src/adapters/express/generators.js';
import { addAnchor as expressAnchor, allowOrigins as expressOrigins } from '../../src/adapters/express/index.js';
import { addAnchor as goAnchor } from '../../src/adapters/go/index.js';
import { publicApiUrl } from '../../src/adapters/nuxt/index.js';
import { projectNames, allowOrigins as springOrigins } from '../../src/adapters/spring/index.js';
import { listVariable } from '../../src/adapters/sveltekit/index.js';
import type { PatchResult } from '../../src/core/contracts/operations.js';
import { addGoImports, wrapHandler } from '../../src/core/patch/go.js';
import { addDependencies } from '../../src/core/patch/maven.js';
import { addProperties } from '../../src/core/patch/properties.js';
import { addToArray } from '../../src/patchers/arrays.js';

const web = 'http://localhost:5173';
const content = (r: PatchResult): string => {
  if (r.status !== 'changed') throw new Error(r.status);
  return r.content;
};
/** The second run of every edit must find nothing to do. */
const once = (source: string, edit: (s: string) => PatchResult): string => {
  const next = content(edit(source));
  expect(edit(next).status).toBe('already-applied');
  return next;
};

describe('frontend settings', () => {
  it('adds a route to an empty and to a filled list', () => {
    const add = (s: string): PatchResult => addToArray(s, 'routes', "{ path: '/x' }", "'/x'");
    expect(once('export const routes: Routes = [];\n', add)).toBe(
      "export const routes: Routes = [\n  { path: '/x' },\n];\n",
    );
    expect(once("const router = createRouter({\n  routes: [\n    { path: '/' },\n  ],\n});\n", add)).toContain(
      "{ path: '/' },\n    { path: '/x' },\n  ]",
    );
    expect(add('const router = make();').status).toBe('cannot-apply');
  });

  it('lists variables for SvelteKit, and only marks PUBLIC_ ones as public', () => {
    const empty =
      "import { defineEnvVars } from '@sveltejs/kit/env';\n\nexport const variables = defineEnvVars({\n});\n";
    const first = once(empty, (s) => listVariable(s, 'PUBLIC_API_URL'));
    const both = once(first, (s) => listVariable(s, 'DATABASE_URL'));
    expect(both).toContain(
      'PUBLIC_API_URL: { public: true, schema: (value) => value },\n\tDATABASE_URL: { schema: (value) => value }\n});',
    );
  });

  it('adds the address to nuxt.config.ts, with or without a last comma', () => {
    for (const comma of [',', '']) {
      const next = once(`export default defineNuxtConfig({\n  devtools: { enabled: true }${comma}\n})\n`, (s) =>
        publicApiUrl(s, web),
      );
      expect(next).toContain('devtools: { enabled: true },\n  runtimeConfig: {');
    }
    expect(
      once("export default defineNuxtConfig({\n  runtimeConfig: {\n    public: { a: '' },\n  },\n})\n", (s) =>
        publicApiUrl(s, web),
      ),
    ).toContain(`public: { a: '', apiUrl: '${web}' },`);
    expect(publicApiUrl('export default defineNuxtConfig({\n  runtimeConfig,\n})\n', web).status).toBe('cannot-apply');
  });

  it('switches Angular to the development environment', () => {
    const config = '{\n  "configurations": {\n    "development": {\n      "optimization": false\n    }\n  }\n}\n';
    const next = once(config, useEnvironments);
    expect(JSON.parse(next).configurations.development.fileReplacements[0].with).toBe(
      'src/environments/environment.development.ts',
    );
    const [production] = environmentValue('/app', 'apiUrl', 'a', 'b', 'note');
    if (production?.kind !== 'patch') throw new Error('not a patch');
    expect(content(production.apply(production.createWith ?? '') as PatchResult)).toBe(
      "export const environment = {\n  // note\n  apiUrl: 'b',\n};\n",
    );
  });
});

describe('Express', () => {
  const app =
    "import express from 'express';\n\nconst server = express();\n\nserver.get('/', home);\n\nserver.use((req, res) => {\n  res.status(404).end();\n});\n\nserver.listen(3000);\n";

  it('puts routes before the handler for unknown addresses', () => {
    const next = once(app, expressAnchor);
    expect(next.indexOf('joinends:routes')).toBeGreaterThan(next.indexOf('home'));
    expect(next.indexOf('joinends:routes')).toBeLessThan(next.indexOf('404'));
  });
  it('puts routes before the start of the server when there is no such handler', () => {
    const next = once(app.replace(/server\.use[^]*?\}\);\n\n/, ''), expressAnchor);
    expect(next.indexOf('joinends:routes')).toBeLessThan(next.indexOf('server.listen'));
  });
  it('allows origins once, and leaves an existing setup alone', () => {
    const next = once(app, (s) => expressOrigins(s, [web]));
    expect(next).toContain("import cors from 'cors';");
    expect(next).toContain(
      `const server = express();\nserver.use(cors({ origin: (process.env.CORS_ORIGINS ?? '${web}').split(',').map((o) => o.trim()) }));`,
    );
    expect(content(expressOrigins(next, ['http://localhost:3002']))).toContain(`'${web},http://localhost:3002'`);
    expect(expressOrigins(app.replace('server.get', 'server.use(cors());\nserver.get'), [web]).status).toBe(
      'cannot-apply',
    );
  });
  it('adds a table with the imports it needs', () => {
    const next = once("import { integer, pgTable } from 'drizzle-orm/pg-core';\n", (s) =>
      addTable(s, 'postgresql', 'orders', 'orders'),
    );
    expect(next).toContain("import { integer, pgTable, varchar } from 'drizzle-orm/pg-core';");
    expect(next).toContain("export const orders = pgTable('orders', {");
  });
});

describe('Go', () => {
  const main =
    'package main\n\nimport (\n\t"log"\n\t"net/http"\n)\n\nfunc main() {\n\trouter := http.NewServeMux()\n\tlog.Fatal(http.ListenAndServe(":8080", router))\n}\n';

  it('sorts imports into the right group', () => {
    const next = addGoImports(main, ['context', 'example.com/x/internal/web', 'log']);
    expect(next).toContain('import (\n\t"context"\n\t"log"\n\t"net/http"\n\n\t"example.com/x/internal/web"\n)');
    expect(addGoImports(next, ['context', 'example.com/x/internal/web'])).toBe(next);
    expect(addGoImports('package a\n', ['fmt'])).toBe('package a\n\nimport (\n\t"fmt"\n)\n');
    expect(addGoImports('package a\n\nimport "os"\n', ['fmt'])).toContain('import (\n\t"fmt"\n\t"os"\n)');
  });
  it('wraps the handler, however the server is started', () => {
    expect(once(main, (s) => wrapHandler(s, 'allowOrigins', 'router'))).toContain(
      'ListenAndServe(":8080", allowOrigins(router))',
    );
    expect(
      once('s := &http.Server{\n\tHandler:           mux,\n}', (s) => wrapHandler(s, 'allowOrigins', 'mux')),
    ).toContain('Handler:           allowOrigins(mux),');
    expect(once('Handler: sentry.Handler(mux),', (s) => wrapHandler(s, 'allowOrigins', 'mux'))).toBe(
      'Handler: sentry.Handler(allowOrigins(mux)),',
    );
    expect(wrapHandler('package main', 'allowOrigins', 'mux').status).toBe('cannot-apply');
  });
  it('adds the marker below the router', () => {
    expect(once(main, goAnchor)).toMatch(/NewServeMux\(\)\n\t\/\/ .*joinends:routes\n/);
  });
});

describe('Spring Boot', () => {
  const pom =
    '<project>\n\t<dependencyManagement>\n\t\t<dependencies>\n\t\t</dependencies>\n\t</dependencyManagement>\n\t<dependencies>\n\t\t<dependency>\n\t\t\t<groupId>a</groupId>\n\t\t\t<artifactId>b</artifactId>\n\t\t</dependency>\n\t</dependencies>\n\t<build>\n\t</build>\n</project>\n';

  it('adds dependencies to the main list only', () => {
    const next = once(pom, (s) => addDependencies(s, ['a:b', 'org.x:y:1.0@runtime']));
    expect(next).toContain(
      '\t\t</dependency>\n\t\t<dependency>\n\t\t\t<groupId>org.x</groupId>\n\t\t\t<artifactId>y</artifactId>\n\t\t\t<version>1.0</version>\n\t\t\t<scope>runtime</scope>\n\t\t</dependency>\n\t</dependencies>\n\t<build>',
    );
    expect(next.match(/<artifactId>b</g)).toHaveLength(1);
  });
  it('keeps settings that are already there', () => {
    expect(
      once('server.port=9000\n', (s) =>
        addProperties(
          s,
          [
            ['server.port', '1'],
            ['a.b', 'c'],
          ],
          'Mine',
        ),
      ),
    ).toBe('server.port=9000\n\n# Mine\na.b=c\n');
  });
  it('adds origins to the default', () => {
    const java = '@Value("${CORS_ORIGINS:}") String[] origins';
    const next = once(java, (s) => springOrigins(s, [web]));
    expect(content(springOrigins(next, ['http://localhost:3002']))).toBe(
      `@Value("\${CORS_ORIGINS:${web},http://localhost:3002}") String[] origins`,
    );
  });
  it('makes names that Java accepts', () => {
    expect(projectNames('My Shop')).toEqual({
      artifact: 'my-shop',
      pkg: 'com.example.myshop',
      cls: 'MyShopApplication',
    });
    expect(projectNames('spring').cls).toBe('MainApplication');
    expect(projectNames('new').pkg).toBe('com.example.appnew');
    expect(projectNames('2048')).toEqual({ artifact: '2048', pkg: 'com.example.app2048', cls: 'App2048Application' });
  });
});
