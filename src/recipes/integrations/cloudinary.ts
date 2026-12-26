import { goTidy } from '../../adapters/_shared/go.js';
import { environmentValue } from '../../adapters/angular/index.js';
import { DOTENV } from '../../adapters/rails/index.js';
import type { RecipeInput } from '../../core/contracts/recipe.js';

const cloudName = { key: 'CLOUDINARY_CLOUD_NAME', comment: 'From https://console.cloudinary.com/settings/api-keys' };
const serverKeys = [cloudName, { key: 'CLOUDINARY_API_KEY' }, { key: 'CLOUDINARY_API_SECRET', secret: true }];
const verifiedOn = '2026-12-25';

export const cloudinary: RecipeInput = {
  id: 'cloudinary',
  version: '1.0.0',
  kind: 'integration',
  title: 'Cloudinary',
  implementations: [
    {
      id: 'nextjs-cloudinary',
      target: { ecosystem: 'js', frameworks: ['nextjs'] },
      packages: { runtime: ['cloudinary@^2', 'server-only'] },
      files: [{ template: 'cloudinary/nextjs.ts.ejs', to: 'src/integrations/cloudinary/index.ts' }],
      env: serverKeys,
      nextSteps: [
        'Copy the CLOUDINARY_ keys into .env, then import { cloudinary } from "@/integrations/cloudinary" in server code.',
      ],
      docsUrl: 'https://cloudinary.com/documentation/node_integration',
      verifiedOn,
    },
    {
      id: 'nestjs-cloudinary',
      target: { ecosystem: 'js', frameworks: ['nestjs'] },
      packages: { runtime: ['cloudinary@^2', '@nestjs/config@^12'] },
      files: [
        { template: 'cloudinary/nest-module.ts.ejs', to: 'src/integrations/cloudinary/cloudinary.module.ts' },
        { template: 'cloudinary/nest-service.ts.ejs', to: 'src/integrations/cloudinary/cloudinary.service.ts' },
      ],
      env: serverKeys,
      patches: [
        {
          type: 'nest-module',
          file: 'src/app.module.ts',
          array: 'imports',
          symbol: 'CloudinaryModule',
          from: './integrations/cloudinary/cloudinary.module',
        },
      ],
      nextSteps: ['Copy the CLOUDINARY_ keys into .env, then inject CloudinaryService where you need it.'],
      docsUrl: 'https://cloudinary.com/documentation/node_integration',
      verifiedOn,
    },
    {
      // Cloudinary's own SDK: the cloudinary-laravel 3.0.2 wrapper does not support Laravel 13.
      id: 'laravel-cloudinary',
      target: { ecosystem: 'php', frameworks: ['laravel'] },
      packages: { runtime: ['cloudinary/cloudinary_php:^3.0'] },
      files: [
        { template: 'cloudinary/laravel-config.php.ejs', to: 'config/cloudinary.php' },
        { template: 'cloudinary/laravel-client.php.ejs', to: 'app/Integrations/Cloudinary/CloudinaryClient.php' },
      ],
      env: serverKeys,
      nextSteps: [
        'Copy the CLOUDINARY_ keys into .env, then type-hint App\\Integrations\\Cloudinary\\CloudinaryClient in a controller.',
      ],
      docsUrl: 'https://cloudinary.com/documentation/php_integration',
      verifiedOn,
    },
    {
      id: 'react-cloudinary',
      target: { ecosystem: 'js', frameworks: ['react'] },
      packages: { runtime: ['@cloudinary/url-gen@^1', '@cloudinary/react@^1'] },
      files: [{ template: 'cloudinary/browser.ts.ejs', to: 'src/integrations/cloudinary/index.ts' }],
      // Only the cloud name: everything in a browser app is public.
      env: [{ ...cloudName, key: 'VITE_CLOUDINARY_CLOUD_NAME' }],
      nextSteps: [
        'Copy VITE_CLOUDINARY_CLOUD_NAME into .env. Show an image with <AdvancedImage cldImg={cloudinary.image("sample")} /> from @cloudinary/react.',
      ],
      docsUrl: 'https://cloudinary.com/documentation/react_integration',
      verifiedOn,
    },
    {
      // cloudinary-react-native only allows Expo versions up to 53, so this uses the plain JavaScript SDK.
      id: 'expo-cloudinary',
      target: { ecosystem: 'js', frameworks: ['expo'] },
      packages: { runtime: ['@cloudinary/url-gen@^1'] },
      files: [{ template: 'cloudinary/browser.ts.ejs', to: 'src/integrations/cloudinary/index.ts' }],
      env: [{ ...cloudName, key: 'EXPO_PUBLIC_CLOUDINARY_CLOUD_NAME' }],
      nextSteps: [
        'Copy EXPO_PUBLIC_CLOUDINARY_CLOUD_NAME into .env. Give cloudinary.image("sample").toURL() to an image component.',
      ],
      docsUrl: 'https://cloudinary.com/documentation/javascript_integration',
      verifiedOn,
    },
    {
      id: 'rails-cloudinary',
      target: { ecosystem: 'ruby', frameworks: ['rails'] },
      packages: { runtime: ['cloudinary:~> 2.4'], dev: [DOTENV] },
      files: [{ template: 'cloudinary/rails.rb.ejs', to: 'config/initializers/cloudinary.rb' }],
      env: serverKeys,
      nextSteps: ['Copy the CLOUDINARY_ keys into .env, then call Cloudinary::Uploader.upload where you need it.'],
      docsUrl: 'https://cloudinary.com/documentation/rails_integration',
      verifiedOn,
    },
    {
      id: 'django-cloudinary',
      target: { ecosystem: 'python', frameworks: ['django'] },
      packages: { runtime: ['cloudinary>=1.44,<2', 'django-environ>=0.14,<1'] },
      files: [
        { template: 'django/empty.py.ejs', to: 'integrations/__init__.py' },
        { template: 'cloudinary/django.py.ejs', to: 'integrations/cloudinary_client.py' },
      ],
      env: serverKeys,
      nextSteps: [
        'Copy the CLOUDINARY_ keys into .env, then use "from integrations.cloudinary_client import cloudinary".',
      ],
      docsUrl: 'https://cloudinary.com/documentation/django_integration',
      verifiedOn,
    },
    {
      id: 'fastapi-cloudinary',
      target: { ecosystem: 'python', frameworks: ['fastapi'] },
      packages: { runtime: ['cloudinary>=1.44,<2', 'python-dotenv>=1,<2'] },
      files: [
        { template: 'django/empty.py.ejs', to: 'app/integrations/__init__.py' },
        { template: 'cloudinary/fastapi.py.ejs', to: 'app/integrations/cloudinary_client.py' },
      ],
      env: serverKeys,
      nextSteps: [
        'Copy the CLOUDINARY_ keys into .env, then use "from <%= pkg %>integrations.cloudinary_client import cloudinary".',
      ],
      docsUrl: 'https://cloudinary.com/documentation/python_quickstart',
      verifiedOn,
    },
    ...['nuxt', 'sveltekit', 'express'].map((framework) => ({
      id: `${framework}-cloudinary`,
      target: { ecosystem: 'js' as const, frameworks: [framework] },
      packages: { runtime: ['cloudinary@^2'] },
      files: [{ template: 'cloudinary/node.ts.ejs', to: 'src/integrations/cloudinary/index.ts' }],
      env: serverKeys,
      nextSteps: [
        'Copy the CLOUDINARY_ keys into .env, then import { cloudinary } from <%= src %>integrations/cloudinary in server code.',
      ],
      docsUrl: 'https://cloudinary.com/documentation/node_integration',
      verifiedOn: '2026-12-26',
    })),
    {
      id: 'vue-cloudinary',
      target: { ecosystem: 'js', frameworks: ['vue'] },
      packages: { runtime: ['@cloudinary/url-gen@^1', '@cloudinary/vue@^1'] },
      files: [{ template: 'cloudinary/browser.ts.ejs', to: 'src/integrations/cloudinary/index.ts' }],
      env: [{ ...cloudName, key: 'VITE_CLOUDINARY_CLOUD_NAME' }],
      nextSteps: [
        'Copy VITE_CLOUDINARY_CLOUD_NAME into .env. Show an image with <AdvancedImage :cldImg="cloudinary.image(\'sample\')" /> from @cloudinary/vue.',
      ],
      docsUrl: 'https://cloudinary.com/documentation/vue_integration',
      verifiedOn: '2026-12-26',
    },
    {
      // Angular has no .env files; see the hook.
      id: 'angular-cloudinary',
      target: { ecosystem: 'js', frameworks: ['angular'] },
      packages: { runtime: ['@cloudinary/url-gen@^1', '@cloudinary/ng@^2'] },
      files: [{ template: 'cloudinary/angular.ts.ejs', to: 'src/integrations/cloudinary/index.ts' }],
      nextSteps: [
        'Set cloudinaryCloudName in the two files in src/environments. Show an image with <advanced-image [cldImg]="image" /> from @cloudinary/ng.',
      ],
      docsUrl: 'https://cloudinary.com/documentation/angular_integration',
      verifiedOn: '2026-12-26',
    },
    {
      id: 'go-cloudinary',
      target: { ecosystem: 'go', frameworks: ['go'] },
      packages: { runtime: ['github.com/cloudinary/cloudinary-go/v2@v2'] },
      files: [{ template: 'cloudinary/go.go.ejs', to: 'internal/integrations/cloudinary/cloudinary.go' }],
      env: serverKeys,
      nextSteps: [
        'Copy the CLOUDINARY_ keys into .env, then call cloudinary.New() from <%= module %>/internal/integrations/cloudinary.',
      ],
      docsUrl: 'https://cloudinary.com/documentation/go_integration',
      verifiedOn: '2026-12-26',
    },
    {
      id: 'spring-cloudinary',
      target: { ecosystem: 'java', frameworks: ['spring'] },
      packages: { runtime: ['com.cloudinary:cloudinary-http5:2.8.0'] },
      files: [
        { template: 'cloudinary/CloudinaryConfig.java.ejs', to: 'app/integrations/cloudinary/CloudinaryConfig.java' },
      ],
      env: serverKeys,
      nextSteps: [
        'Copy the CLOUDINARY_ keys into .env, then ask for a Cloudinary in the constructor of any Spring class.',
      ],
      docsUrl: 'https://cloudinary.com/documentation/java_integration',
      verifiedOn: '2026-12-26',
    },
  ],
  hooks: {
    'angular-cloudinary': async (ctx) =>
      environmentValue(
        ctx.appDir,
        'cloudinaryCloudName',
        '',
        '',
        'From https://console.cloudinary.com/settings/api-keys',
      ),
    'go-cloudinary': async (ctx) => [goTidy(ctx)],
  },
};
