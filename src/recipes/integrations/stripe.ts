import { goTidy } from '../../adapters/_shared/go.js';
import { environmentValue } from '../../adapters/angular/index.js';
import { DOTENV } from '../../adapters/rails/index.js';
import type { RecipeInput } from '../../core/contracts/recipe.js';
import { nestServer, nodeServers, pythonServers, type Service } from './_shared.js';

const verifiedOn = '2026-12-26';
const KEYS = 'From https://dashboard.stripe.com/test/apikeys';
const publishable = { key: 'STRIPE_PUBLISHABLE_KEY', comment: `${KEYS}. It starts with pk_ and may be public.` };
const service: Service = {
  id: 'stripe',
  name: 'Stripe',
  env: [{ key: 'STRIPE_SECRET_KEY', comment: `${KEYS}. It starts with sk_.`, secret: true }],
  verifiedOn,
};
const SERVER = 'https://docs.stripe.com/sdks/server-side';
const BROWSER = 'https://docs.stripe.com/sdks/stripejs-react';
const COPY = 'Copy STRIPE_SECRET_KEY into .env, then';

export const stripe: RecipeInput = {
  id: 'stripe',
  version: '1.0.0',
  kind: 'integration',
  title: 'Stripe',
  implementations: [
    ...nodeServers(service, ['stripe@^23'], 'stripe', SERVER),
    nestServer(service, ['stripe@^23'], SERVER),
    ...pythonServers(service, ['stripe>=17,<18'], 'stripe_client', 'stripe_client', SERVER),
    {
      id: 'react-stripe',
      target: { ecosystem: 'js', frameworks: ['react'] },
      packages: { runtime: ['@stripe/stripe-js@^10', '@stripe/react-stripe-js@^8'] },
      files: [{ template: 'stripe/browser.ts.ejs', to: 'src/integrations/stripe/index.ts' }],
      env: [{ ...publishable, exposure: 'client' }],
      nextSteps: [
        'Copy VITE_STRIPE_PUBLISHABLE_KEY into .env, then give getStripe() to <Elements> from @stripe/react-stripe-js. Payments are created in your backend.',
      ],
      docsUrl: BROWSER,
      verifiedOn,
    },
    {
      id: 'vue-stripe',
      target: { ecosystem: 'js', frameworks: ['vue'] },
      packages: { runtime: ['@stripe/stripe-js@^10'] },
      files: [{ template: 'stripe/browser.ts.ejs', to: 'src/integrations/stripe/index.ts' }],
      env: [{ ...publishable, exposure: 'client' }],
      nextSteps: [
        'Copy VITE_STRIPE_PUBLISHABLE_KEY into .env, then call getStripe() where you show a payment form. Payments are created in your backend.',
      ],
      docsUrl: 'https://docs.stripe.com/js',
      verifiedOn,
    },
    {
      id: 'angular-stripe',
      target: { ecosystem: 'js', frameworks: ['angular'] },
      packages: { runtime: ['@stripe/stripe-js@^10'] },
      files: [{ template: 'stripe/angular.ts.ejs', to: 'src/integrations/stripe/index.ts' }],
      nextSteps: [
        'Set stripePublishableKey in the two files in src/environments, then call getStripe() where you show a payment form. Payments are created in your backend.',
      ],
      docsUrl: 'https://docs.stripe.com/js',
      verifiedOn,
    },
    {
      id: 'expo-stripe',
      target: { ecosystem: 'js', frameworks: ['expo'] },
      // The version that Expo 58 is tested with.
      packages: { runtime: ['@stripe/stripe-react-native@0.81.0'] },
      files: [{ template: 'stripe/expo.tsx.ejs', to: 'src/integrations/stripe/index.tsx' }],
      env: [{ ...publishable, exposure: 'client' }],
      nextSteps: [
        'Copy EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY into .env, then put <PaymentsProvider> around the screens that take payments. It works on Android and iOS, not on the web.',
      ],
      docsUrl: 'https://docs.expo.dev/versions/latest/sdk/stripe/',
      verifiedOn,
    },
    {
      id: 'laravel-stripe',
      target: { ecosystem: 'php', frameworks: ['laravel'] },
      packages: { runtime: ['stripe/stripe-php:^24.0'] },
      files: [
        { template: 'stripe/laravel-config.php.ejs', to: 'config/stripe.php' },
        { template: 'stripe/laravel-client.php.ejs', to: 'app/Integrations/Stripe/StripeGateway.php' },
      ],
      env: service.env,
      nextSteps: [`${COPY} type-hint App\\Integrations\\Stripe\\StripeGateway in a controller and use its $client.`],
      docsUrl: SERVER,
      verifiedOn,
    },
    {
      id: 'rails-stripe',
      target: { ecosystem: 'ruby', frameworks: ['rails'] },
      packages: { runtime: ['stripe:~> 22.0'], dev: [DOTENV] },
      files: [{ template: 'stripe/rails.rb.ejs', to: 'config/initializers/stripe.rb' }],
      env: service.env,
      nextSteps: [`${COPY} call Stripe::Checkout::Session.create and the like where you need them.`],
      docsUrl: SERVER,
      verifiedOn,
    },
    {
      id: 'go-stripe',
      target: { ecosystem: 'go', frameworks: ['go'] },
      packages: { runtime: ['github.com/stripe/stripe-go/v87@v87'] },
      files: [{ template: 'stripe/go.go.ejs', to: 'internal/integrations/stripe/stripe.go' }],
      env: service.env,
      nextSteps: [`${COPY} call stripe.New() from <%= module %>/internal/integrations/stripe.`],
      docsUrl: SERVER,
      verifiedOn,
    },
    {
      id: 'spring-stripe',
      target: { ecosystem: 'java', frameworks: ['spring'] },
      packages: { runtime: ['com.stripe:stripe-java:35.0.0'] },
      files: [{ template: 'stripe/StripeConfig.java.ejs', to: 'app/integrations/stripe/StripeConfig.java' }],
      env: service.env,
      nextSteps: [
        `${COPY} ask for an ObjectProvider<StripeClient> in the constructor of any Spring class. With a plain StripeClient, the app only starts when the key is set.`,
      ],
      docsUrl: SERVER,
      verifiedOn,
    },
  ],
  hooks: {
    'angular-stripe': async (ctx) => environmentValue(ctx.appDir, 'stripePublishableKey', '', '', publishable.comment),
    'go-stripe': async (ctx) => [goTidy(ctx)],
  },
};
