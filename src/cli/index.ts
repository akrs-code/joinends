#!/usr/bin/env node
import { Command, InvalidArgumentError, Option } from 'commander';
import { FIELD_TYPES } from '../core/contracts/field.js';
import { UserError } from '../core/errors.js';
import { version } from '../core/package-root.js';
import { adopt } from './commands/adopt.js';
import { dev } from './commands/dev.js';
import { doctor } from './commands/doctor.js';
import { type InitOptions, init, resume } from './commands/init.js';
import { presetList, presetRemove, presetSave, presetShow } from './commands/preset.js';
import { add, connect, generate, rollback, skillAdd, skillList, skillUpdate } from './commands/project.js';
import { verify } from './commands/verify.js';
import { registry } from './registry.js';
import { type GlobalOptions, Ui } from './ui.js';

// A closed pipe, as in "joinends ... | head", must not stop work that is half done.
process.stdout.on('error', () => undefined);
process.stderr.on('error', () => undefined);

const program = new Command('joinends')
  .description('Pick a frontend, pick a backend, and wire up databases, SDKs, resources and AI skills.')
  .version(version())
  .showHelpAfterError('Run with --help to see the options.');

/** Adds the options every command accepts, so they work after the command name. */
function command(parent: Command, name: string, description: string): Command {
  return parent
    .command(name)
    .description(description)
    .option('--dry-run', 'show what would happen without changing anything')
    .option('-y, --yes', 'never ask; use defaults and fail when an answer is required')
    .option('--json', 'print the result as JSON')
    .option('--cwd <dir>', 'run as if started in this folder')
    .addOption(
      new Option('--on-failure <action>', 'what to do with partial changes')
        .choices(['ask', 'keep', 'rollback'])
        .default('ask'),
    )
    .option('--verbose', 'show the output of every tool');
}

const names = (side: 'frontend' | 'backend'): string => [...registry.forSide(side).map((a) => a.id), 'none'].join(', ');
const collect = (value: string, all: string[] = []): string[] => [...all, value];
const seconds = (value: string): number => {
  if (!/^[1-9]\d{0,4}$/.test(value)) throw new InvalidArgumentError('Use a whole number of seconds.');
  return Number(value);
};
const ui = (o: GlobalOptions): Ui => new Ui(o);

command(program, 'init [name]', 'create a project')
  .option(
    '--preset <name>',
    'use choices you saved with "joinends preset save", or a preset file; other flags win over it',
  )
  .option('--frontend <framework>', names('frontend'))
  .option('--backend <framework>', names('backend'))
  .option('--app <id:framework[:pm]>', 'add another app; can be repeated', collect)
  .option('--pm <manager>', 'pnpm, npm, yarn or bun, for JS/TS apps')
  .option('--db <engine>', 'postgres, mysql, sqlite, mongodb or none')
  .option('--compose', 'run the database with Docker Compose')
  .option('--no-compose', 'do not, when a preset says so')
  .option('--ci', 'run the tests of every app on GitHub')
  .option('--no-ci', 'do not, when a preset says so')
  .option('--layout <layout>', 'single, separate or monorepo (modular is a shortcut for --structure modular)')
  .option('--orchestrator <tool>', 'shared commands in a monorepo: turbo for JS apps; just or make for mixed ones')
  .option('--structure <structure>', 'default or modular')
  .option('--no-install', 'do not install packages')
  .option('--no-connect', 'do not connect the frontend to the backend')
  .option('--no-git', 'do not create a git repository')
  .option('--skip-checks', 'do not check installed tools first')
  .action((name: string | undefined, o: InitOptions & GlobalOptions) => init(ui(o), name, o));

command(program, 'doctor', 'check that the tools you need are installed')
  .option('--for <frameworks>', 'comma-separated, e.g. nextjs,laravel')
  .addOption(new Option('--pm <manager>', 'package manager to check').choices(['pnpm', 'npm', 'yarn', 'bun']))
  .action((o) => doctor(ui(o), o));

command(
  program,
  'generate <kind> <name> [fields...]',
  'generate a controller, service, model, module or resource, with fields such as total:number',
)
  .alias('g')
  .addHelpText(
    'after',
    `\nFields: name:type, or name:type:optional. Types: ${FIELD_TYPES.join(', ')}.\nExample: joinends generate resource orders total:number status:string note:text:optional`,
  )
  .option('--app <id>', 'app to generate in')
  .option('--feature <name>', 'feature folder to put it in')
  .option('--no-tests', 'do not create test files')
  .action((kind: string, name: string, fields: string[], o) => generate(ui(o), kind, name, fields, o));

command(
  program,
  'add <recipe>',
  `add a database or SDK (${[...registry.recipes.keys()].join(', ')}), docker to run the database, or ci to run the tests on GitHub`,
)
  .option('--app <id>', 'app to add it to')
  .option('--replace-env', 'change keys that already exist in .env.example')
  .option('--no-install', 'do not install packages')
  .action((id: string, o) => add(ui(o), id, o));

const skill = program.command('skill').description('install skills for AI coding agents');
command(
  skill,
  'add [source]',
  'install a skill: bundled, from a folder, from GitHub (owner/repo/folder), or native:<tool>',
)
  .option('--app <id>', 'install inside one app instead of the project root')
  .option('--target <targets>', 'agents, claude, cursor (default: agents,claude)')
  .action((source: string | undefined, o) => skillAdd(ui(o), source, o));
command(skill, 'list', 'list installed skills').action((o) => skillList(ui(o)));
command(skill, 'update [name]', 'update installed skills')
  .option('--force', 'replace local edits')
  .action((name: string | undefined, o) => skillUpdate(ui(o), name, o));

const preset = program.command('preset').description('save the choices of a project and use them for the next one');
command(preset, 'save <name>', 'save the choices of this project')
  .option('--force', 'replace a preset with the same name')
  .action((name: string, o) => presetSave(ui(o), name, o));
command(preset, 'list', 'list your presets').action((o) => presetList(ui(o)));
command(preset, 'show <name>', 'print a preset, for example to share it as a file').action((name: string, o) =>
  presetShow(ui(o), name),
);
command(preset, 'remove <name>', 'delete a preset').action((name: string, o) => presetRemove(ui(o), name));

command(program, 'dev [apps...]', 'start every app, or only the ones you name').action((ids: string[], o) =>
  dev(ui(o), ids),
);
command(program, 'verify', 'start every app, check that the frontends reach the backend, and stop them again')
  .option('--timeout <seconds>', 'how long an app may take to start', seconds, 180)
  .action((o) => verify(ui(o), o));
command(program, 'connect', 'connect a frontend to a backend: API address, CORS and a sample call')
  .option('--frontend <id>', 'app that makes the calls')
  .option('--backend <id>', 'app that answers them')
  .action((o) => connect(ui(o), o));
command(program, 'adopt', 'use joinends in a project you already have').action((o) => adopt(ui(o)));

command(program, 'resume', 'continue an init that did not finish').action((o) => resume(ui(o)));
command(program, 'rollback', 'undo the last joinends command in this project').action((o) => rollback(ui(o)));

try {
  await program.parseAsync();
} catch (error) {
  if (error instanceof UserError) {
    process.stderr.write(`\n${error.message}\n${error.hint ? `${error.hint}\n` : ''}`);
    process.exitCode = error.exitCode;
  } else {
    process.stderr.write(
      `\njoinends hit an unexpected problem:\n${error instanceof Error ? error.stack : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
