import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type RequestListener, type Server } from 'node:http';
import { type AddressInfo, createServer as createSocket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkCall, lastMessages, missingEnv, otherPort, verify } from '../../src/cli/commands/verify.js';
import { registry } from '../../src/cli/registry.js';
import { Ui } from '../../src/cli/ui.js';
import { planContext } from '../../src/core/context.js';
import { type App, ManifestSchema } from '../../src/core/contracts/manifest.js';
import { findLinks } from '../../src/layouts/verify.js';

let root: string;
beforeEach(async () => void (root = await mkdtemp(join(tmpdir(), 'joinends verify '))));
afterEach(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
const put = async (files: Record<string, string>): Promise<void> => {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), text);
  }
};
const app = (id: string, framework: string, role: string, port: number, extra: object = {}) => ({
  id,
  path: id,
  ecosystem: 'js',
  framework,
  role,
  packageManager: 'npm',
  port,
  ...extra,
});
const manifest = (...apps: object[]) =>
  ManifestSchema.parse({ manifestVersion: 1, name: 'x', layout: { repo: 'separate' }, apps });
const laravel = (port: number) => app('api', 'laravel', 'api', port, { ecosystem: 'php', packageManager: 'composer' });
const links = (...apps: object[]) => findLinks(planContext(root, manifest(...apps)), registry);
const helper = (env: string, url: string) => `const API_URL = ${env} ?? '${url}';\n`;

describe('the address a frontend calls', () => {
  const react = app('web', 'react', 'web', 5173);
  const next = app('web', 'nextjs', 'web', 3000);
  const nest = (port: number, id = 'api') => app(id, 'nestjs', 'api', port);
  const vite = (url: string) => ({ 'web/src/lib/api.ts': helper('import.meta.env.VITE_API_URL', url) });

  it('matches the backend, also with another name for this computer', async () => {
    await put(vite('http://127.0.0.1:3001/'));
    expect(await links(react, nest(3001))).toMatchObject([{ status: 'ok', api: { id: 'api' } }]);
  });
  it('is wrong after the port of the backend changed, and names the file', async () => {
    await put(vite('http://localhost:3001'));
    expect(await links(react, nest(3005))).toMatchObject([
      {
        status: 'wrong',
        problem: 'web calls http://localhost:3001, but api is at http://localhost:3005',
        fix: 'Change the address in web/src/lib/api.ts to http://localhost:3005.',
      },
    ]);
  });
  it('is wrong when only the path differs', async () => {
    await put(vite('http://localhost:8000'));
    expect(await links(react, laravel(8000))).toMatchObject([
      { status: 'wrong', problem: expect.stringContaining('api is at http://localhost:8000/api') },
    ]);
  });
  it('is checked against a backend that also has pages of its own', async () => {
    const full = (port: number) => ({ ...laravel(port), role: 'fullstack' });
    await put(vite('http://localhost:8000'));
    // It may answer on any path, not only the one for new API routes.
    expect(await links(react, full(8000))).toMatchObject([{ status: 'ok', api: { id: 'api' } }]);
    expect(await links(react, full(8001))).toMatchObject([
      { status: 'wrong', problem: expect.stringContaining('api is at http://localhost:8001') },
    ]);
  });
  it('is no problem when a frontend and an app with its own pages have nothing to do with each other', async () => {
    await put({ 'web/package.json': '{}' });
    expect(await links(react, { ...laravel(8000), role: 'fullstack' })).toEqual([]);
  });
  it('comes from the .env file that wins in that framework', async () => {
    const env = {
      'web/.env.local': 'X_API_URL="http://localhost:1"',
      'web/.env.development': 'X_API_URL=http://localhost:2',
    };
    const named = (name: string) =>
      Object.fromEntries(Object.entries(env).map(([file, text]) => [file, text.replace('X', name)]));
    await put({ ...vite('http://localhost:3001'), ...named('VITE') });
    expect(await links(react, nest(3001))).toMatchObject([
      { url: 'http://localhost:2', fix: expect.stringContaining('VITE_API_URL in web/.env.development ') },
    ]);
    await put({
      'web/src/lib/api.ts': helper('process.env.NEXT_PUBLIC_API_URL', 'http://localhost:3001'),
      ...named('NEXT_PUBLIC'),
    });
    expect(await links(next, nest(3001))).toMatchObject([{ url: 'http://localhost:1' }]);
  });
  it('reports an old address in .env.example', async () => {
    await put({ ...vite('http://localhost:3005'), 'web/.env.example': 'VITE_API_URL=http://localhost:3001\n' });
    expect(await links(react, nest(3005))).toMatchObject([{ status: 'ok', staleExample: 'http://localhost:3001' }]);
  });
  it('is not judged when it is on the internet, on the frontend itself, or not set up', async () => {
    await put(vite('https://api.example.com'));
    expect(await links(react, nest(3001))).toMatchObject([{ status: 'skipped' }]);
    await put(vite('/api'));
    expect(await links(react, nest(3001))).toMatchObject([{ status: 'proxied', url: 'http://localhost:5173/api' }]);
    await put({ 'web/src/lib/api.ts': 'export const mine = 1;' });
    expect(await links(react, nest(3001))).toMatchObject([{ status: 'skipped' }]);
    expect(await links(react)).toEqual([]);
  });
  it('names every backend when it is not clear which one is meant', async () => {
    await put(vite('http://localhost:9'));
    expect(await links(react, nest(3001, 'one'), nest(3002, 'two'))).toMatchObject([
      { problem: expect.stringMatching(/one is at .*3001 and two is at .*3002/) },
    ]);
  });
});

it('finds the port an app really uses, and ignores other addresses', () => {
  expect(otherPort(['  Local: http://localhost:3010/'], 3000)).toBe('3010');
  expect(otherPort(['http://localhost:3000'], 3000)).toBeUndefined();
  expect(otherPort(['connect ECONNREFUSED 127.0.0.1:5432'], 3000)).toBeUndefined();
});

it('keeps the reason of a Java crash in view', () => {
  const trace = ['Started', 'Caused by: no MongoDB address', ...Array.from({ length: 40 }, (_, i) => `at ${i}`)];
  expect(lastMessages(trace)).toMatch(
    /^Its last messages:\nCaused by: no MongoDB address\n\.\.\.\nat 25\n[^]*at 39\n.*--verbose/,
  );
  expect(lastMessages(['only this'])).toBe('Its last messages:\nonly this');
});

it('names what is missing from .env', async () => {
  const project = manifest(app('api', 'nestjs', 'api', 3001));
  const check = () => missingEnv(planContext(root, project), project.apps[0] as App);
  expect(await check()).toBeNull();
  await put({ 'api/.env.example': 'A=\nB=2\n# C=3\n' });
  expect(await check()).toMatch(/^api\/\.env does not exist/);
  await put({ 'api/.env': 'A=1\n' });
  expect(await check()).toBe('api/.env does not have B, which .env.example lists.');
  await put({ 'api/.env': 'A=1\nB=\n' });
  expect(await check()).toBeNull();
});

describe('the call', () => {
  const servers: Server[] = [];
  afterEach(() => void servers.splice(0).forEach((s) => void s.close()));
  const serve = async (listener: RequestListener): Promise<string> => {
    const server = createServer(listener);
    servers.push(server);
    await new Promise<void>((done) => void server.listen(0, '127.0.0.1', done));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  const client = app('web', 'react', 'web', 5173) as unknown as App;
  const allow = {
    'access-control-allow-origin': 'http://localhost:5173',
    'access-control-allow-headers': 'Accept, Content-Type',
  };

  it('passes only when a browser would show the answer', async () => {
    const good = await serve((_q, r) => void r.writeHead(200, allow).end('{"status": "ok"}'));
    expect(await checkCall(client, good)).toMatchObject({ ok: true });
    const blocked = await serve((_q, r) => void r.writeHead(200).end('{"status":"ok"}'));
    expect(await checkCall(client, blocked)).toMatchObject({ ok: false, text: expect.stringContaining('block') });
    const page = await serve((_q, r) => void r.writeHead(200, allow).end('<html>'));
    expect(await checkCall(client, page)).toMatchObject({ ok: false });
    const broken = await serve((_q, r) => void r.writeHead(500, allow).end());
    expect(await checkCall(client, broken)).toMatchObject({ ok: false, text: expect.stringContaining('500') });
  });
  it('still checks CORS when the sample route was deleted', async () => {
    const cors = await serve(
      (q, r) => void r.writeHead(q.method === 'OPTIONS' ? 204 : 404, q.method === 'OPTIONS' ? allow : {}).end(),
    );
    expect(await checkCall(client, cors)).toMatchObject({ ok: true });
    const none = await serve((_q, r) => void r.writeHead(404).end());
    expect(await checkCall(client, none)).toMatchObject({ ok: false });
  });
  it('fails when a browser could read but not send JSON', async () => {
    const asked: unknown[] = [];
    /** Answers GET well, and OPTIONS as given. */
    const answering = (status: number, headers: Record<string, string>) =>
      serve((q, r) => {
        if (q.method === 'GET') return void r.writeHead(200, allow).end('{"status":"ok"}');
        asked.push([
          q.method,
          q.headers.origin,
          q.headers['access-control-request-method'],
          q.headers['access-control-request-headers'],
        ]);
        r.writeHead(status, headers).end();
      });
    const only = { 'access-control-allow-origin': 'http://localhost:5173' };
    const cases: [number, Record<string, string>, string | null][] = [
      [204, allow, null],
      [200, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, null],
      [204, only, 'Content-Type'],
      [204, { ...only, 'access-control-allow-headers': 'X-Content-Type' }, 'Content-Type'],
      [204, { 'access-control-allow-headers': 'content-type' }, 'does not accept http://localhost:5173'],
      [401, allow, '401'],
      [307, { ...allow, location: '/login' }, '307'],
    ];
    for (const [status, headers, problem] of cases)
      expect(await checkCall(client, await answering(status, headers))).toMatchObject(
        problem === null ? { ok: true } : { ok: false, text: expect.stringContaining(problem) },
      );
    // It never sends a real POST.
    expect(asked.filter((a) => (a as string[])[2] === 'POST')).toEqual(
      cases.map(() => ['OPTIONS', 'http://localhost:5173', 'POST', 'content-type']),
    );
    expect(asked.every((a) => (a as string[])[0] === 'OPTIONS')).toBe(true);
  });
  it('warns when a browser would block edits or deletes', async () => {
    /** Says which methods it allows, or refuses to answer about the others as some backends do. */
    const allowing = (methods: string, refuses = false) =>
      serve((q, r) => {
        if (q.method === 'GET') return void r.writeHead(200, allow).end('{"status":"ok"}');
        const asked = String(q.headers['access-control-request-method']);
        const no = refuses && !methods.includes(asked);
        r.writeHead(no ? 400 : 204, { ...allow, 'access-control-allow-methods': methods }).end();
      });
    const cases: [string, string | null][] = [
      ['GET, POST, PUT, PATCH, DELETE', null],
      ['*', null],
      // Backends use PUT or PATCH for edits, seldom both.
      ['get,post,put,delete', null],
      ['GET,POST,PATCH,DELETE', null],
      ['GET,POST', 'PUT, PATCH and DELETE'],
      ['GET,POST,PUT', 'DELETE'],
      ['GET,POST,DELETE', 'PUT and PATCH'],
    ];
    for (const [methods, blocked] of cases) {
      const outcome = await checkCall(client, await allowing(methods));
      expect(outcome.ok).toBe(true);
      if (blocked === null) expect(outcome).not.toHaveProperty('warning');
      else expect(outcome).toMatchObject({ warning: expect.stringContaining(`would block ${blocked} `) });
    }
    expect(await checkCall(client, await allowing('GET,POST', true))).toMatchObject({
      ok: true,
      warning: expect.stringContaining('PUT, PATCH and DELETE'),
    });
  });
  it('asks nothing about calls to the frontend itself', async () => {
    const methods: unknown[] = [];
    const url = await serve((q, r) => {
      methods.push(q.method);
      r.end('{"status":"ok"}');
    });
    const port = Number(new URL(url).port);
    // The page and the call share one address, as with a development server that passes calls on.
    const own = { ...client, port } as App;
    expect(await checkCall(own, `http://localhost:${port}`)).toMatchObject({ ok: true });
    expect(methods).toEqual(['GET']);
  });
  it('fails when nothing answers', async () => {
    const url = await serve(() => undefined);
    await new Promise((done) => servers.pop()?.close(done));
    expect(await checkCall(client, url)).toMatchObject({ ok: false, detail: 'ECONNREFUSED' });
  });
});

describe('verify', { timeout: 60_000 }, () => {
  const freePort = () =>
    new Promise<number>((done) => {
      const socket = createSocket().listen(0, () => {
        const { port } = socket.address() as AddressInfo;
        socket.close(() => done(port));
      });
    });
  const dev = (code: string) => ({ 'package.json': '{"scripts":{"dev":"node server.cjs"}}', 'server.cjs': code });
  const inside = (folder: string, files: Record<string, string>) =>
    Object.fromEntries(Object.entries(files).map(([k, v]) => [`${folder}/${k}`, v]));
  const backend = `require('http').createServer((q, r) => r.writeHead(200, { 'access-control-allow-origin': process.env.WEB, 'access-control-allow-headers': 'content-type' }).end('{"status":"ok"}')).listen(process.env.PORT)`;

  /** Two small programs that stand in for the apps. */
  const project = async (code: { web?: string; api?: string; origin?: string }) => {
    const [web, api] = [await freePort(), await freePort()];
    vi.stubEnv('WEB', code.origin ?? `http://localhost:${web}`);
    await put({
      'joinends.json': JSON.stringify(manifest(app('web', 'react', 'web', web), app('api', 'express', 'api', api))),
      ...inside('web', dev(code.web ?? `require('http').createServer((q, r) => r.end('page')).listen(${web})`)),
      ...inside('api', dev(code.api ?? backend)),
      'web/node_modules/.keep': '',
      'api/node_modules/.keep': '',
      'web/src/lib/api.ts': helper('import.meta.env.VITE_API_URL', `http://localhost:${api}`),
    });
    return { web, api };
  };
  const run = async (timeout = 30) => {
    const out: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process.stdout, 'write').mockImplementation((text) => out.push(String(text)) > 0);
    const error = await verify(new Ui({ json: true, cwd: root }), { timeout }).then(
      () => null,
      (e: Error) => e.message,
    );
    vi.restoreAllMocks();
    return { error, result: out.length > 0 ? JSON.parse(out.join('')) : null };
  };
  const closed = (port: number) =>
    fetch(`http://localhost:${port}`).then(
      () => false,
      () => true,
    );
  afterEach(() => void vi.unstubAllEnvs());

  it('starts both apps, checks the call, and stops them', async () => {
    const { web, api } = await project({});
    const { error, result } = await run();
    expect(error).toBeNull();
    expect(result.ok).toBe(true);
    expect(result.steps.at(-1).text).toBe(`web reaches http://localhost:${api}`);
    expect([await closed(web), await closed(api)]).toEqual([true, true]);
  });
  it('fails when the backend accepts another address', async () => {
    await project({ origin: 'http://localhost:1' });
    expect(await run()).toMatchObject({ error: '1 problem found.', result: { ok: false } });
  });
  it('shows the last messages of an app that crashes, and still checks the other', async () => {
    const { web } = await project({ api: `console.log('no database'); process.exit(3)` });
    const { error, result } = await run();
    expect(error).toBe('1 problem found.');
    expect(result.steps).toContainEqual(
      expect.objectContaining({ status: 'fail', detail: expect.stringContaining('no database') }),
    );
    expect(result.steps).toContainEqual(
      expect.objectContaining({ status: 'done', text: `web runs on http://localhost:${web}` }),
    );
  });
  it('gives up on an app that never answers', async () => {
    await project({ api: `console.log('ready on http://localhost:1234'); setInterval(() => {}, 1000)` });
    const { result } = await run(5);
    expect(result.steps).toContainEqual(
      expect.objectContaining({ status: 'fail', text: expect.stringContaining('api runs on port 1234') }),
    );
  });
  it('starts nothing when a port is taken', async () => {
    const { api } = await project({});
    const other = createServer().listen(api);
    const { error } = await run();
    await new Promise((done) => other.close(done));
    expect(error).toMatch(/Nothing was started[^]*already in use/);
  });
});
