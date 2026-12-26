import { goTidy } from '../../adapters/_shared/go.js';
import { DOTENV } from '../../adapters/rails/index.js';
import type { RecipeInput } from '../../core/contracts/recipe.js';
import { nestServer, nodeServers, pythonServers, type Service } from './_shared.js';

const verifiedOn = '2026-12-26';
const service: Service = {
  id: 'resend',
  name: 'Resend',
  env: [
    { key: 'RESEND_API_KEY', comment: 'From https://resend.com/api-keys', secret: true },
    {
      key: 'EMAIL_FROM',
      placeholder: 'onboarding@resend.dev',
      comment:
        'This test address only sends to your own email. For others, add your domain at https://resend.com/domains',
    },
  ],
  verifiedOn,
};
const NODE_DOCS = 'https://resend.com/docs/send-with-nodejs';

export const resend: RecipeInput = {
  id: 'resend',
  version: '1.0.0',
  kind: 'integration',
  title: 'Email (Resend)',
  implementations: [
    ...nodeServers(service, ['resend@^6'], 'sendEmail', NODE_DOCS),
    nestServer(service, ['resend@^6'], NODE_DOCS),
    ...pythonServers(
      service,
      ['resend>=2.61,<3'],
      'resend_client',
      'send_email',
      'https://resend.com/docs/send-with-python',
    ),
    {
      // Laravel comes with the settings for Resend. Only the package is missing.
      id: 'laravel-resend',
      target: { ecosystem: 'php', frameworks: ['laravel'] },
      packages: { runtime: ['resend/resend-php:^1.0'] },
      env: [{ key: 'RESEND_API_KEY', comment: 'From https://resend.com/api-keys', secret: true }],
      nextSteps: [
        'Copy RESEND_API_KEY into .env. Then set MAIL_MAILER=resend, and MAIL_FROM_ADDRESS to an address of a domain you added to Resend, or to onboarding@resend.dev for a test.',
      ],
      docsUrl: 'https://laravel.com/docs/mail#resend-driver',
      verifiedOn,
    },
    {
      id: 'rails-resend',
      target: { ecosystem: 'ruby', frameworks: ['rails'] },
      packages: { runtime: ['resend:~> 1.25'], dev: [DOTENV] },
      files: [{ template: 'resend/rails.rb.ejs', to: 'config/initializers/resend.rb' }],
      env: service.env,
      nextSteps: [
        'Copy the keys into .env. Your mailers then send with Resend, from EMAIL_FROM unless they set an address themselves.',
      ],
      docsUrl: 'https://resend.com/docs/send-with-rails',
      verifiedOn,
    },
    {
      id: 'go-resend',
      target: { ecosystem: 'go', frameworks: ['go'] },
      packages: { runtime: ['github.com/resend/resend-go/v3@v3'] },
      files: [{ template: 'resend/go.go.ejs', to: 'internal/integrations/email/email.go' }],
      env: service.env,
      nextSteps: ['Copy the keys into .env, then call email.New() from <%= module %>/internal/integrations/email.'],
      docsUrl: 'https://resend.com/docs/send-with-go',
      verifiedOn,
    },
    {
      id: 'spring-resend',
      target: { ecosystem: 'java', frameworks: ['spring'] },
      packages: { runtime: ['com.resend:resend-java:4.36.0'] },
      files: [{ template: 'resend/EmailSender.java.ejs', to: 'app/integrations/resend/EmailSender.java' }],
      env: service.env,
      nextSteps: ['Copy the keys into .env, then ask for an EmailSender in the constructor of any Spring class.'],
      docsUrl: 'https://resend.com/docs/send-with-java',
      verifiedOn,
    },
  ],
  hooks: { 'go-resend': async (ctx) => [goTidy(ctx)] },
};
