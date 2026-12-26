# mixstack

Set up a project with any frontend and any backend, in one command.

```sh
npx mixstack init shop --frontend nextjs --backend laravel --db postgres
```

You pick the two sides separately, from 7 frontends and 8 backends. mixstack then:

- runs each framework's own official setup tool, so you get the standard project
- installs the database library and writes its settings
- lets the frontend call the backend
- generates resources, with their fields, validation and tests
- adds services such as Stripe, S3 storage, email and Sentry
- shows every change first with `--dry-run`, and undoes the last command with `rollback`

It is not an AI app builder. It does the setup, and you write the app.

| Frontend | Backend | Database |
| --- | --- | --- |
| Next.js, React, Vue, Nuxt, SvelteKit, Angular, Expo | NestJS, Express, Laravel, Rails, Django, FastAPI, Go, Spring Boot | PostgreSQL, MySQL, SQLite, MongoDB |

**Status:** early. Commands and files may still change before 1.0. It is tested most on Linux. If something fails on Windows or macOS, please [report it](https://github.com/akrs-code/mixstack/issues).

## Install

Needs Node.js 22.12 or newer. Vue and SvelteKit need 22.18, and Angular and Nuxt need 22.22.3. Some choices need more:

| For | Install |
| --- | --- |
| Laravel | PHP 8.3+ and Composer; with MongoDB also the PHP extension `mongodb` 2.5+ |
| Rails | Ruby 3.2+, Bundler and Rails 8.1 |
| Django, FastAPI | [uv](https://docs.astral.sh/uv/), which downloads Python itself |
| Go | Go 1.24+ |
| Spring Boot | A Java JDK 17+; it downloads Maven itself |
| Django or Rails with MySQL | MySQL's client library, because the drivers are compiled during the install |
| `mixstack add docker`, `--compose` | Docker |

```sh
npm install -g mixstack
mixstack doctor
```

`mixstack doctor` checks your tools and tells you how to install what is missing.

## Use

```sh
mixstack init                 # asks for a name, frontend, backend, package manager and database
mixstack init shop --frontend nextjs --backend laravel --db postgres --yes

cd shop
mixstack dev                  # starts every app; Ctrl+C stops them all
mixstack generate resource invoices total:number status:string --app backend
mixstack add cloudinary --app backend
mixstack add ci               # runs the tests on GitHub
mixstack preset save mine     # then: mixstack init next-shop --preset mine
mixstack skill add mixstack-project
```

| Command | What it does |
| --- | --- |
| `mixstack init [name]` | Creates a project |
| `mixstack dev [apps...]` | Starts every app, or only the ones you name |
| `mixstack connect` | Connects a frontend to a backend; `init` already does this for new projects |
| `mixstack adopt` | Sets up mixstack in a project you already have |
| `mixstack doctor` | Checks the tools you need |
| `mixstack generate <kind> <name> [fields...]` | Makes a `controller`, `service`, `model`, `module` or `resource`, and registers it |
| `mixstack add <recipe>` | Adds `db:postgres`, `db:mysql`, `db:sqlite`, `db:mongodb`, `cloudinary`, `stripe`, `s3`, `resend` or `sentry` |
| `mixstack add docker` | Runs the project's database with Docker, so you do not install it |
| `mixstack add ci` | Runs the tests of every app on GitHub |
| `mixstack preset save\|list\|show\|remove` | Keeps your choices for the next project |
| `mixstack skill add\|list\|update` | Manages skills for AI coding agents |
| `mixstack resume` | Continues an `init` that did not finish |
| `mixstack rollback` | Undoes the last command |

| Choice | Options |
| --- | --- |
| Frontend | Next.js, React (Vite), Vue, Nuxt, SvelteKit, Angular, Expo, none |
| Backend | NestJS, Express, Laravel, Rails, Django, FastAPI, Go, Spring Boot, none |
| Database | PostgreSQL, MySQL, SQLite, MongoDB, none |
| Layout | `separate`, `monorepo`, or `single` for one app |
| Structure | `default`, or `modular` for NestJS, Express, Laravel, FastAPI, Go and Spring Boot |
| JS package manager | pnpm, npm, yarn, bun |

Useful flags:

- `--dry-run` shows every command and file change without making any.
- `--yes` never asks. If an answer is required, it stops and names the flag to pass.
- `--json` prints the result as JSON.
- `--on-failure keep|rollback` decides what happens to a half-finished run.

## One repository for several apps

`mixstack init shop --layout monorepo` puts every app in `apps/` and sets up one way to run them:

- **JavaScript only:** Turborepo, with a shared install. `npm run dev` or `npm run build` in the root runs every app.
- **Mixed languages:** a `justfile` or a `Makefile` with `dev`, `install` and `db` tasks. Choose with `--orchestrator just|make|none`. On Windows, `just` is the easier one to install.

For more than one frontend or backend, name each app: `mixstack init shop --app web:nextjs --app mobile:expo --app api:nestjs --layout monorepo`.

## Fields

```sh
mixstack generate resource orders total:number status:string note:text:optional
```

This writes the model, the validation, the code that reads and saves, and a test. Without fields you get the same files to fill in yourself. `generate model` takes fields too.

- Types: `string` (up to 255 characters), `text`, `integer`, `number`, `boolean`, `date` and `datetime`. Fields are required unless you add `:optional`.
- `number` can lose tiny fractions, as in most languages. For money, use an `integer` with the amount in cents.
- Express and Go need a database first. NestJS, FastAPI and Spring Boot work without one, but then only check the input.
- In Laravel apps that render pages, the controller stays empty, because mixstack does not make the pages.
- mixstack does not change files that are already there. To add a field to an existing resource, edit its files.

## Presets

A preset holds the choices of a project you made: the frameworks, package manager, database, layout, services, Docker and GitHub tests.

```sh
mixstack preset save mine                       # in a project
mixstack init next-shop --preset mine           # the same choices again
mixstack init other --preset mine --db sqlite   # any flag wins over the preset
mixstack preset show mine > team.json           # share it; use it with --preset ./team.json
```

`mixstack init` without flags offers your presets first. They are kept in `~/.mixstack/presets` (set `MIXSTACK_PRESET_DIR` to move them). Keys, code, skills and ports are not saved in them.

## Docker

`mixstack add docker`, or `--compose` with `init`, writes a `docker-compose.yml` with every database server the project uses.

```sh
docker compose up -d --wait   # start
docker compose down           # stop; add -v to delete the data too
```

The login goes into `.env.example`. If you have a `.env`, mixstack prints what to change in it. The server is for development only and accepts connections from your computer only. If the same database is already installed and running, stop it first, because both use the same port. SQLite needs no server.

## Tests on GitHub

`mixstack add ci`, or `--ci` with `init`, writes `.github/workflows/tests.yml`. On every push and pull request, GitHub installs each app, checks its types, builds it and runs its tests, with a new empty database when the app uses one. An app without tests is only checked and built.

- Commit your migrations. The tests of Django and Rails apps need them.
- Run `mixstack add ci` again after you add an app or a test script. It only changes the part between `mixstack:start` and `mixstack:end`, so put your own jobs below that.
- The workflow uses no keys and can only read your code.

## Databases

mixstack installs the database library, writes the settings and adds the keys to `.env.example`. It prints the migration commands but does not run them; only Spring Boot runs new migrations by itself, each time it starts. React, Vue, Angular and Expo apps get no database, because everything in them is visible to their users.

| Framework | Library | Migrations |
| --- | --- | --- |
| Next.js, Nuxt, SvelteKit, Express | Drizzle | drizzle-kit |
| NestJS | TypeORM | TypeORM |
| Laravel, Rails, Django | their own | their own |
| FastAPI | SQLAlchemy | Alembic |
| Go | `database/sql` | goose, with `go run ./cmd/migrate` |
| Spring Boot | Spring Data JPA | Flyway |

With MongoDB, the JavaScript frameworks use Mongoose and the others use the library MongoDB recommends for them.

## Services

`mixstack add <service> --app <id>` installs the official SDK, puts its code in an `integrations` folder and adds the keys to `.env.example`. Copy them to `.env` and fill them in.

| Service | What you get | Works with |
| --- | --- | --- |
| `cloudinary` | A client for images and video | every framework |
| `stripe` | A client with your secret key. React, Vue, Angular and Expo get Stripe's payment form code instead, with the publishable key | every framework |
| `s3` | A client, and links that let browsers upload and view private files. Set `S3_ENDPOINT` for other storage, such as Cloudflare R2 or MinIO | frameworks with a server |
| `resend` | Email with Resend. Laravel and Rails send their normal mail through it | frameworks with a server |
| `sentry` | Reports of errors that nothing catches. It patches the files that start your app | every framework |

- Secret keys only go into server code. That is why React, Vue, Angular and Expo apps cannot have `s3` or `resend`: call your backend instead.
- Apps start and build without the keys. The Stripe and email code tells you which key is missing when you call it. In Spring Boot, ask for an `ObjectProvider<StripeClient>`, because with a plain `StripeClient` the app needs the key to start.
- Sentry reports leave out who the user is and what they sent. Tracing, logs, session replay and source map uploads are off, because they need more choices or cost more; Sentry's guide for your framework, which mixstack links to, shows how to turn them on.

## Skills for AI coding agents

```sh
mixstack skill add mixstack-project                       # comes with mixstack
mixstack skill add ./my-skill                         # a folder
mixstack skill add anthropics/skills/skills/pdf       # GitHub: owner/repo/folder, #branch if you want one
mixstack skill add native:laravel-boost               # Laravel's own skills; native:expo-agent-cli for Expo
mixstack skill update
```

AI agents follow what a skill says, so read one from GitHub before you use it. mixstack records the exact commit it installed.

## Frontend and backend together

When you pick both, `init` connects them:

- The frontend gets `lib/api.ts`, a small helper for calling the backend.
- The backend accepts browser requests from the frontend's address only.
- A sample page calls the backend. Run `mixstack dev` and open the address `init` printed, such as `http://localhost:3000/connection-check`, to see it answer. Delete the `connection-check` files, and their route, tab or module entry, when you no longer need them.

The addresses default to your local ports. In production, set the API address for the frontend (the key ending in `API_URL` in its `.env.example`; for Angular, `src/environments/environment.ts`) and `CORS_ORIGINS` for the backend. Pass `--no-connect` to skip all this.

## Use it in an existing project

Run `mixstack adopt` in the project's folder. It finds apps in any framework listed above, up to three folders deep, and lists them in `mixstack.json`. In Laravel, FastAPI, Express and Go apps it also adds one marker comment where routes are registered. Go apps also get a small helper package, `internal/web`. Express apps must use TypeScript, and Go apps must use Go's own `http.NewServeMux`. After that, `generate`, `add`, `connect` and `dev` work there.

It warns you when an app uses a framework version mixstack is not tested with, or already has a database library. `adopt` does not change your code beyond that.

## What it does with your files

- It adds keys to `.env.example` and never touches `.env`. Existing keys are kept and reported. The one exception is `init`, where a chosen database replaces the framework's default database keys; the change is printed.
- It does not overwrite your files. Running the same command twice changes nothing.
- If it cannot edit a file safely, it leaves the file alone and prints the step to do by hand.
- `rollback` restores changed files and removes files it created. Files you edited afterwards are left alone. Installed packages and database changes are not undone.
- Undo data is kept in `~/.mixstack/state`, outside your project. Set `MIXSTACK_STATE_DIR` to move it.

## Contributing

Bug reports, ideas and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems [in private](SECURITY.md).

## License

[Apache License 2.0](LICENSE). The files mixstack writes into your project are yours, with no conditions.
