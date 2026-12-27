# Changelog

While the version starts with 0, commands and files may still change between releases.

## 0.9.0

- `joinends verify` starts every app, checks that the frontends reach the backend the way a browser would, and stops them again. It names the file to change when a port, an API address or a CORS setting no longer matches.
- joinends no longer comes with its own skill, `joinends-project`. Copies you installed stay as they are. `joinends skill add` still installs skills from a folder, from GitHub or from your framework.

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
