import { goTidy } from '../../adapters/_shared/go.js';
import { DOTENV } from '../../adapters/rails/index.js';
import type { RecipeInput } from '../../core/contracts/recipe.js';
import { nestServer, nodeServers, pythonServers, type Service } from './_shared.js';

const verifiedOn = '2026-12-26';
/** Only for servers: whoever has these keys can read and change the files. Browsers get links instead. */
const service: Service = {
  id: 's3',
  name: 'S3',
  env: [
    { key: 'S3_BUCKET' },
    { key: 'AWS_REGION', placeholder: 'us-east-1' },
    {
      key: 'AWS_ACCESS_KEY_ID',
      comment: 'From https://console.aws.amazon.com/iam/. Leave both keys empty on an AWS server that has a role.',
    },
    { key: 'AWS_SECRET_ACCESS_KEY', secret: true },
    { key: 'S3_ENDPOINT', comment: 'Only for storage from another provider, such as Cloudflare R2 or MinIO' },
  ],
  verifiedOn,
};
const JS = 'https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/welcome.html';
const js = ['@aws-sdk/client-s3@^3', '@aws-sdk/s3-request-presigner@^3'];
const CORS = 'Before browsers can use upload links, allow your site in the CORS settings of the bucket.';
const withCors = <T extends { nextSteps?: string[] | undefined }>(impl: T): T => ({
  ...impl,
  nextSteps: [...(impl.nextSteps ?? []), CORS],
});

export const s3: RecipeInput = {
  id: 's3',
  version: '1.0.0',
  kind: 'integration',
  title: 'S3 storage',
  implementations: [
    ...nodeServers(service, js, 'downloadUrl, uploadUrl', JS),
    nestServer(service, js, JS),
    ...pythonServers(
      service,
      ['boto3>=1.45,<2'],
      's3_storage',
      'download_url, upload_url',
      'https://docs.aws.amazon.com/boto3/latest/',
    ),
    {
      // Laravel comes with an S3 disk and its variables. Only the package is missing.
      id: 'laravel-s3',
      target: { ecosystem: 'php' as const, frameworks: ['laravel'] },
      packages: { runtime: ['league/flysystem-aws-s3-v3:^3.0'] },
      env: [
        { key: 'AWS_ACCESS_KEY_ID', comment: 'From https://console.aws.amazon.com/iam/' },
        { key: 'AWS_SECRET_ACCESS_KEY', secret: true },
        { key: 'AWS_DEFAULT_REGION', placeholder: 'us-east-1' },
        { key: 'AWS_BUCKET' },
        {
          key: 'AWS_ENDPOINT',
          comment: 'Only for storage from another provider. Then also set AWS_USE_PATH_STYLE_ENDPOINT to true.',
        },
      ],
      nextSteps: [
        "Fill in the AWS_ keys in .env, then use Storage::disk('s3'). Set FILESYSTEM_DISK=s3 to make it the default.",
      ],
      docsUrl: 'https://laravel.com/docs/filesystem#s3-driver-configuration',
      verifiedOn,
    },
    {
      id: 'rails-s3',
      target: { ecosystem: 'ruby' as const, frameworks: ['rails'] },
      packages: { runtime: ['aws-sdk-s3:~> 1.250'], dev: [DOTENV] },
      files: [{ template: 's3/rails.rb.ejs', to: 'app/integrations/s3_storage.rb' }],
      env: service.env,
      nextSteps: [
        'Copy the keys into .env, then call S3Storage.upload_url and S3Storage.download_url where you need them.',
      ],
      docsUrl: 'https://docs.aws.amazon.com/sdk-for-ruby/v3/developer-guide/welcome.html',
      verifiedOn,
    },
    {
      id: 'go-s3',
      target: { ecosystem: 'go' as const, frameworks: ['go'] },
      packages: {
        runtime: [
          'github.com/aws/aws-sdk-go-v2@latest',
          'github.com/aws/aws-sdk-go-v2/config@latest',
          'github.com/aws/aws-sdk-go-v2/service/s3@latest',
        ],
      },
      files: [{ template: 's3/go.go.ejs', to: 'internal/integrations/storage/storage.go' }],
      env: service.env,
      nextSteps: ['Copy the keys into .env, then call storage.New() from <%= module %>/internal/integrations/storage.'],
      docsUrl: 'https://docs.aws.amazon.com/sdk-for-go/v2/developer-guide/welcome.html',
      verifiedOn,
    },
    {
      id: 'spring-s3',
      target: { ecosystem: 'java' as const, frameworks: ['spring'] },
      packages: { runtime: ['software.amazon.awssdk:s3:2.61.7'] },
      files: ['S3Config', 'S3Storage'].map((name) => ({
        template: `s3/${name}.java.ejs`,
        to: `app/integrations/s3/${name}.java`,
      })),
      env: service.env,
      nextSteps: ['Copy the keys into .env, then ask for an S3Storage in the constructor of any Spring class.'],
      docsUrl: 'https://docs.aws.amazon.com/sdk-for-java/latest/developer-guide/home.html',
      verifiedOn,
    },
  ].map(withCors),
  hooks: { 'go-s3': async (ctx) => [goTidy(ctx)] },
};
