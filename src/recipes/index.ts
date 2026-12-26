import { mongodb } from './db/mongodb.js';
import { mysql } from './db/mysql.js';
import { postgres } from './db/postgres.js';
import { sqlite } from './db/sqlite.js';
import { cloudinary } from './integrations/cloudinary.js';
import { resend } from './integrations/resend.js';
import { s3 } from './integrations/s3.js';
import { sentry } from './integrations/sentry.js';
import { stripe } from './integrations/stripe.js';

export const recipes = [postgres, mysql, sqlite, mongodb, cloudinary, stripe, s3, resend, sentry];
