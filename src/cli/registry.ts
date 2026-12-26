import { adapters } from '../adapters/index.js';
import { Registry } from '../core/registry.js';
import { recipes } from '../recipes/index.js';

export const registry = new Registry(adapters, recipes);
