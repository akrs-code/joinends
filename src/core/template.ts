import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import ejs from 'ejs';
import { packageRoot } from './package-root.js';

/** Renders a file from templates/. */
export async function renderTemplate(name: string, data: object): Promise<string> {
  const template = await readFile(join(packageRoot(), 'templates', ...name.split('/')), 'utf8');
  return ejs.render(template.replace(/\r\n/g, '\n'), data);
}
