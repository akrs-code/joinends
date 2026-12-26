import type { FrameworkAdapter } from './contracts/adapter.js';
import type { App } from './contracts/manifest.js';
import { type Recipe, type RecipeImplementation, type RecipeInput, RecipeSchema } from './contracts/recipe.js';
import { UsageError } from './errors.js';

export class Registry {
  readonly adapters = new Map<string, FrameworkAdapter>();
  readonly recipes = new Map<string, Recipe>();

  constructor(adapters: readonly FrameworkAdapter[], recipes: readonly RecipeInput[]) {
    for (const adapter of adapters) this.adapters.set(adapter.id, adapter);
    for (const { hooks, ...data } of recipes) {
      this.recipes.set(data.id, { ...RecipeSchema.parse(data), ...(hooks ? { hooks } : {}) });
    }
  }

  forSide(side: 'frontend' | 'backend'): FrameworkAdapter[] {
    return [...this.adapters.values()].filter((a) => a.sides.includes(side));
  }

  adapter(id: string): FrameworkAdapter {
    const found = this.adapters.get(id);
    if (!found)
      throw new UsageError(`Unknown framework "${id}".`, `Available: ${[...this.adapters.keys()].join(', ')}`);
    return found;
  }

  recipe(id: string): Recipe {
    const found = this.recipes.get(id);
    if (!found)
      throw new UsageError(
        `Unknown recipe "${id}".`,
        `Available: ${[...this.recipes.keys(), 'docker', 'ci'].join(', ')}`,
      );
    return found;
  }

  /** An implementation that names the framework beats one that names only the ecosystem. */
  implementation(recipe: Recipe, app: App): RecipeImplementation {
    const same = recipe.implementations.filter((i) => i.target.ecosystem === app.ecosystem);
    const found =
      same.find((i) => i.target.frameworks?.includes(app.framework)) ??
      same.find((i) => i.target.frameworks === undefined);
    if (found) return found;
    const supported = recipe.implementations.flatMap((i) => i.target.frameworks ?? [`any ${i.target.ecosystem} app`]);
    throw new UsageError(
      `${recipe.title} is not available for ${app.framework} yet.`,
      `Supported: ${supported.join(', ')}`,
    );
  }
}
