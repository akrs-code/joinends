# Contributing

Bug reports, ideas and pull requests are welcome. For a larger change, such as a new framework, open an issue first so we can agree on how it should work. Please follow the [code of conduct](CODE_OF_CONDUCT.md).

## Set up

You need Node.js 22.12 or newer.

```sh
npm install
npm run build
node dist/index.mjs --help
```

## Test

```sh
npm run format                        # fixes the code style; GitHub checks it with "npm run check"
npm run typecheck
npm test                              # quick tests, a few seconds
npm run build && npm run test:e2e     # makes real projects; needs network and every language
npm run test:e2e -- -t "Django"       # one of them
```

The quick tests must pass. Run the real-project tests for the frameworks you change; GitHub runs all of them on your pull request.

## How it is built

- `src/core` plans and runs changes. It knows nothing about any framework, and a test enforces that.
- `src/adapters/<framework>` knows one framework. List a new one in `src/adapters/index.ts`.
- `src/recipes` holds databases and services as data, with their files in `templates/`. List a new one in `src/recipes/index.ts`.

Adapters and recipes never write to disk. They return operations, and `src/core/executor` runs them. That is what makes `--dry-run` and `rollback` work everywhere.

## Rules for changes

- Use a framework's official command when there is one, and pass arguments as a list, never as one string for a shell.
- Running a command twice must change nothing the second time.
- Never overwrite a user's file or an existing key in `.env.example` without asking.
- Every question needs a flag that answers it.
- Add a test. Say in the pull request which systems you tested on.

## License

By sending a change, you agree that it is published under the [Apache License 2.0](LICENSE), like the rest of the project.
