import pluralize from 'pluralize';

const words = (name: string): string[] =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());

export const kebab = (name: string): string => words(name).join('-');
export const pascal = (name: string): string =>
  words(name)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join('');
export const camel = (name: string): string => {
  const joined = pascal(name);
  return joined.charAt(0).toLowerCase() + joined.slice(1);
};
export const singular = (name: string): string => {
  const all = words(name);
  return [...all.slice(0, -1), pluralize.singular(all.at(-1) ?? '')].join('-');
};
export const plural = (name: string): string => {
  const all = words(name);
  return [...all.slice(0, -1), pluralize.plural(all.at(-1) ?? '')].join('-');
};
export const snake = (name: string): string => words(name).join('_');
