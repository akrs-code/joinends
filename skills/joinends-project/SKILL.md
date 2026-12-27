---
name: joinends-project
description: Use when adding a resource, database, SDK or skill to a project that has a joinends.json file, so the joinends CLI does the wiring.
---

# Working in a joinends project

`joinends.json` lists every app with its folder, framework and package manager. Read it first.

- Generate code with `joinends g <controller|service|model|module|resource> <name> --app <id>`. It also registers routes and modules.
- For a `resource` or `model`, list the fields: `joinends g resource orders total:number status:string note:text:optional --app <id>`. Types: string, text, integer, number, boolean, date, datetime. This fills in the model, validation and tests. Files that already exist are kept, so edit those by hand.
- Add a database with `joinends add <db:postgres|db:mysql|db:sqlite|db:mongodb> --app <id>`. Backends can have one, and so can Next.js, Nuxt and SvelteKit apps.
- Add a service with `joinends add <cloudinary|stripe|s3|resend|sentry> --app <id>`. Its code goes into the app's `integrations` folder. `s3` and `resend` (email) need an app with a server; in a browser or Expo app, call the backend instead.
- Run the database locally with `joinends add docker`, then `docker compose up -d --wait`. Run the tests on GitHub with `joinends add ci`; run it again after you add an app or a test script.
- Save the choices of a project with `joinends preset save <name>`, and use them with `joinends init <project> --preset <name>`.
- Start every app with `joinends dev`, or some of them with `joinends dev <id>`.
- Let a frontend call a backend with `joinends connect --frontend <id> --backend <id>`. It sets the API address and CORS.
- After you change a port, an API address or CORS, run `joinends verify`. It starts every app, checks that the frontends reach the backend, stops them, and says which file to change. Stop `joinends dev` first.
- After you add an app by hand, run `joinends adopt` in the project folder to add it to `joinends.json`.
- joinends never runs migrations. It prints the command, and you run it after checking the fields. Spring Boot runs them itself when it starts.
- Add a skill with `joinends skill add <owner/repo/folder>` or `joinends skill add native:<tool>`.
- Preview any command first with `--dry-run`. Undo the last one with `joinends rollback`.
- In scripts, add `--yes` so nothing waits for an answer.

Rules:

- Run package manager commands inside the app's folder, using the manager named in `joinends.json`.
- Keep comments that contain `joinends:routes`, `joinends:setup`, `joinends:start` or `joinends:end`. joinends uses them to place code.
- Put real keys in `.env`, never in `.env.example`.
