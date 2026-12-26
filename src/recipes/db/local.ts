/** Database servers for local development, started with Docker Compose. The login below is not a secret: the ports are open to this computer only. */
const LOGIN = { USER: 'app', PASSWORD: 'app', DATABASE: 'app' };

export const servers: Record<
  string,
  { name: string; image: string; port: number; environment: Record<string, string>; data: string; health: string }
> = {
  'db:postgres': {
    name: 'postgres',
    image: 'postgres:18',
    port: 5432,
    environment: { POSTGRES_USER: LOGIN.USER, POSTGRES_PASSWORD: LOGIN.PASSWORD, POSTGRES_DB: LOGIN.DATABASE },
    data: '/var/lib/postgresql',
    health: `pg_isready -h 127.0.0.1 -U ${LOGIN.USER} -d ${LOGIN.DATABASE}`,
  },
  'db:mysql': {
    name: 'mysql',
    image: 'mysql:8.4',
    port: 3306,
    environment: { MYSQL_ROOT_PASSWORD: LOGIN.PASSWORD, MYSQL_DATABASE: LOGIN.DATABASE },
    data: '/var/lib/mysql',
    health: `mysqladmin ping -h 127.0.0.1 -p${LOGIN.PASSWORD} --silent`,
  },
  'db:mongodb': {
    name: 'mongodb',
    image: 'mongo:8',
    port: 27017,
    environment: {},
    data: '/data/db',
    health: 'mongosh --quiet --eval "db.version()"',
  },
};

/** Fills a recipe's placeholder with the login of the Compose server, so .env.example works as it is. */
export function fillLogin(recipeId: string, key: string, placeholder: string): string {
  const user = recipeId === 'db:mysql' ? 'root' : LOGIN.USER; // tests need a user that may create databases
  if (key.endsWith('_USERNAME')) return user;
  if (key.endsWith('_PASSWORD')) return LOGIN.PASSWORD;
  if (key === 'DB_DATABASE') return LOGIN.DATABASE;
  return placeholder.replace('USER', user).replace('PASSWORD', LOGIN.PASSWORD).replace('DATABASE', LOGIN.DATABASE);
}
