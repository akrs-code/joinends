import { angular } from './angular/index.js';
import { django } from './django/index.js';
import { expo } from './expo/index.js';
import { express } from './express/index.js';
import { fastapi } from './fastapi/index.js';
import { go } from './go/index.js';
import { laravel } from './laravel/index.js';
import { nestjs } from './nestjs/index.js';
import { nextjs } from './nextjs/index.js';
import { nuxt } from './nuxt/index.js';
import { rails } from './rails/index.js';
import { react } from './react/index.js';
import { spring } from './spring/index.js';
import { sveltekit } from './sveltekit/index.js';
import { vue } from './vue/index.js';

/** In the order `init` lists them. */
export const adapters = [
  nextjs,
  react,
  vue,
  nuxt,
  sveltekit,
  angular,
  expo,
  nestjs,
  express,
  laravel,
  rails,
  django,
  fastapi,
  go,
  spring,
];
