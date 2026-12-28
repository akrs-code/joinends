# Changelog

From 1.0.0, a change that breaks existing commands or `joinends.json` files gets a new major version, such as 2.0.0.

## 1.0.0

Checks:

- `joinends verify` also asks the backend what a browser asks before it sends JSON (an OPTIONS request). Before, it could pass while a browser would block those calls.
- `joinends verify` also checks frontends that call a backend with pages of its own, such as some Laravel, Rails and Django apps.

Rollback:

- `joinends rollback` goes back to before the first try when a command failed and you ran it again. Before, it only went back to the half-finished state.
- After a command was stopped suddenly, `rollback` and `resume` save copies of the files they undo, because your own edits may be among them.
- `rollback` keeps a git repository you made or committed to inside a new app. Before, undoing `init` deleted it.
- On Windows, `rollback` no longer stops with an error when a terminal is inside the new project. It empties the folder, which you can then delete yourself.

Projects from other people:

- On Windows, joinends no longer runs a program such as `npm.cmd` or `git.cmd` from the project folder instead of the installed one.
- joinends changes nothing outside the project, also when a link in it leads there. A link inside the project stays a link when its file changes.
- `joinends.json` no longer accepts a `modulesDir` outside the project. One that ends in a slash or uses backslashes is rejected too.
- App folders with spaces or symbols work in the generated Makefile and justfile. Before, part of such a name could run as a command.

Secrets and access:

- `joinends add` makes sure git ignores `.env` when a service needs keys, and warns when `.env` is in git already.
- New Django projects no longer suggest `change-me` as the secret key. They refuse to start with `DEBUG` off and no key set.
- `joinends generate resource` reminds you that the new routes have no login.

## 0.9.0

- `joinends verify` starts every app, checks that the frontends reach the backend the way a browser would, and stops them again. It names the file to change when a port, an API address or a CORS setting no longer matches.

## 0.8.1

A new README, with a picture of `joinends init` and a link to Discussions for questions. The commands work the same as in 0.8.0.

## 0.8.0

New name: mixstack is now joinends. Another developer tool was already called MixStack.

- The command is `joinends`, and projects keep their settings in `joinends.json`.
- Projects made with mixstack 0.7.0 are not converted. Run `joinends adopt` in them.

## 0.7.0

The first public release.

- Pick a frontend and a backend separately: Next.js, React, Vue, Nuxt, SvelteKit, Angular or Expo with NestJS, Express, Laravel, Rails, Django, FastAPI, Go or Spring Boot.
- PostgreSQL, MySQL, SQLite and MongoDB, with Docker if you want it.
- `generate` makes controllers, services, models, modules and resources, with fields and validation.
- `add` sets up Cloudinary, Stripe, S3 storage, Resend and Sentry, and tests on GitHub.
- `connect`, `dev`, `adopt`, presets, skills for AI coding agents, dry runs and rollback.
