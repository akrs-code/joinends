import { describe, expect, it } from 'vitest';
import {
  allowOrigins as djangoOrigins,
  addRoute as djangoRoute,
  readEnvFile,
  setDatabase,
} from '../../src/adapters/django/index.js';
import { allowOrigins as fastapiOrigins } from '../../src/adapters/fastapi/index.js';
import { allowOrigins as railsOrigins, addRoute as railsRoute } from '../../src/adapters/rails/index.js';
import type { PatchResult } from '../../src/core/contracts/operations.js';
import { addImport, addToList } from '../../src/core/patch/python.js';
import { mongoSettings } from '../../src/recipes/db/python.js';
import { loginFromEnv } from '../../src/recipes/db/rails.js';

const web = 'http://localhost:5173';
const admin = 'http://localhost:3002';
const content = (r: PatchResult): string => {
  if (r.status !== 'changed') throw new Error(r.status);
  return r.content;
};

// What "django-admin startproject" writes, shortened.
const settings = `"""
Django settings for config project.
"""

from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent

SECRET_KEY = 'django-insecure-a[b)c'

DEBUG = True

INSTALLED_APPS = [
    'django.contrib.admin',
    'django.contrib.auth',
    'django.contrib.contenttypes',
]

MIDDLEWARE = [
    'django.middleware.security.SecurityMiddleware',
    'django.middleware.common.CommonMiddleware',
]

DATABASES = {
    'default': {
        'ENGINE': 'django.db.backends.sqlite3',
        'NAME': BASE_DIR / 'db.sqlite3',
    }
}
`;

describe('Python lists', () => {
  it('keeps comments, adds a missing comma, and adds an item once', () => {
    const once = content(addToList('A = [\n    "x",  # ] not the end\n    "y"  # last\n]\nB = 1\n', 'A', '"z"'));
    expect(once).toBe('A = [\n    "x",  # ] not the end\n    "y",  # last\n    "z",\n]\nB = 1\n');
    expect(addToList(once, 'A', "'z'").status).toBe('already-applied');
  });
  it('opens up lists on one line', () => {
    expect(content(addToList('A = []\n', 'A', '"z"'))).toBe('A = [\n    "z",\n]\n');
    expect(content(addToList('A = ["x"]\n', 'A', '"z"'))).toBe('A = [\n    "x",\n    "z",\n]\n');
  });
  it('does not guess when the value is not a list', () =>
    expect(addToList('A = load()\n', 'A', '"z"').status).toBe('cannot-apply'));
  it('ignores an item that is only mentioned in a comment', () =>
    expect(addToList('A = [\n    # "z",\n]\n', 'A', '"z"').status).toBe('changed'));
});

describe('Python imports', () => {
  it('joins an existing import and never repeats one', () => {
    const once = addImport('from django.urls import path\n', 'django.urls', 'include');
    expect(once).toBe('from django.urls import include, path\n');
    expect(addImport(once, 'django.urls', 'path')).toBe(once);
  });
  it('goes below the docstring and above other code', () =>
    expect(addImport('"""Doc."""\n\nx = 1\n', 'fastapi', 'FastAPI')).toMatch(
      /^"""Doc\."""\n+from fastapi import FastAPI\n+x = 1/,
    ));
});

describe('Django settings', () => {
  it('reads .env and the database address, once', () => {
    const env = content(readEnvFile(settings));
    expect(env).toContain(`SECRET_KEY = env("DJANGO_SECRET_KEY", default="") or 'django-insecure-a[b)c'`);
    expect(env).toMatch(
      /DEBUG = True\n\n#.*\nif not DEBUG and not env\("DJANGO_SECRET_KEY", default=""\):\n {4}raise /,
    );
    expect(readEnvFile(env).status).toBe('already-applied');
    const db = content(setDatabase(env, 'env.db("DATABASE_URL")'));
    expect(db).toContain('DATABASES = {\n    "default": env.db("DATABASE_URL"),\n}\n');
    expect(setDatabase(db, 'env.db("DATABASE_URL")').status).toBe('already-applied');
    expect(setDatabase(db, 'something()').status).toBe('cannot-apply');
  });
  it('allows a frontend, above the middleware that needs it, and later a second one', () => {
    const once = content(djangoOrigins(settings, [web]));
    expect(once.indexOf('corsheaders.middleware')).toBeLessThan(once.indexOf('CommonMiddleware'));
    expect(djangoOrigins(once, [web]).status).toBe('already-applied');
    expect(content(djangoOrigins(once, [admin]))).toContain(`${web},${admin}`);
    expect(djangoOrigins(`${settings}CORS_ALLOW_ALL_ORIGINS = True\n`, [web]).status).toBe('cannot-apply');
  });
  it('switches to MongoDB once', () => {
    const once = content(mongoSettings(settings, 'config', 'mongodb://localhost:27017'));
    expect(once).toContain('django_mongodb_backend');
    expect(mongoSettings(once, 'config', 'mongodb://localhost:27017').status).toBe('already-applied');
  });
  it('adds a route with its import', () => {
    const urls = "from django.urls import path\n\nurlpatterns = [\n    path('admin/', admin.site.urls),\n]\n";
    const once = content(
      djangoRoute(urls, 'path("", include("orders.urls"))', [{ module: 'django.urls', name: 'include' }]),
    );
    expect(once).toContain('from django.urls import include, path');
    expect(djangoRoute(once, 'path("", include("orders.urls"))', []).status).toBe('already-applied');
  });
});

describe('FastAPI', () => {
  const main =
    'from fastapi import FastAPI\n\napp = FastAPI(title="x", lifespan=make())\n\n\n@app.get("/")\ndef root():\n    return {}\n';
  it('allows a frontend once, and later a second one', () => {
    const once = content(fastapiOrigins(main, [web]));
    expect(once).toMatch(/app = FastAPI\(.*\)\napp\.add_middleware\(\n {4}CORSMiddleware/);
    expect(once).toContain('[o.strip() for o in os.environ.get("CORS_ORIGINS", ');
    expect(fastapiOrigins(once, [web]).status).toBe('already-applied');
    expect(content(fastapiOrigins(once, [admin]))).toContain(`${web},${admin}`);
  });
  it('leaves other setups alone', () => {
    expect(fastapiOrigins('app = create_app()\n', [web]).status).toBe('cannot-apply');
    expect(fastapiOrigins(`${main}app.add_middleware(CORSMiddleware, allow_origins=["*"])\n`, [web]).status).toBe(
      'cannot-apply',
    );
  });
});

describe('Rails', () => {
  it('allows a frontend in a file that has only comments', () => {
    const once = content(railsOrigins('# Be sure to restart\n# origins "example.com"\n', [web]));
    expect(once).toContain(`"${web}"`);
    expect(once).toContain('.split(",").map(&:strip)');
    expect(railsOrigins(once, [web]).status).toBe('already-applied');
    expect(content(railsOrigins(once, [admin]))).toContain(`${web},${admin}`);
    expect(railsOrigins('use Rack::Cors\n', [web]).status).toBe('cannot-apply');
  });
  it('adds a route once', () => {
    const once = content(railsRoute('Rails.application.routes.draw do\nend\n', 'get "x", to: "x#show"'));
    expect(once).toBe('Rails.application.routes.draw do\n  get "x", to: "x#show"\nend\n');
    expect(railsRoute(once, 'get "x", to: "x#show"').status).toBe('already-applied');
  });
  it('reads the login from the environment, but leaves production alone', () => {
    const production = 'production:\n  primary:\n    <<: *default\n    password: <%= ENV["APP_DATABASE_PASSWORD"] %>\n';
    const once = content(
      loginFromEnv(
        `default: &default\n  adapter: mysql2\n  username: root\n  password:\n  host: <%= x %>\n\n${production}`,
      ),
    );
    expect(once.match(/^ {2}username:/gm)).toHaveLength(1);
    expect(once.endsWith(production)).toBe(true);
    expect(loginFromEnv(once).status).toBe('already-applied');
  });
});
