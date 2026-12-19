import 'dotenv/config';
import { DataSource } from 'typeorm';

const isDev = process.env.APP_ENVIRONMENT === 'dev';

export default new DataSource({
  type: 'mysql',
  host: process.env.HOST || '127.0.0.1',
  port: Number(process.env.MYSQL_PORT) || 3306,
  username: isDev ? process.env.MYSQL_USERNAME_LOCAL : process.env.MYSQL_USERNAME_LIVE,
  password: isDev ? process.env.MYSQL_PASSWORD_LOCAL : process.env.MYSQL_PASSWORD_LIVE,
  database: isDev ? process.env.MYSQL_DATABASE_LOCAL : process.env.MYSQL_DATABASE_LIVE,
  entities: ['src/**/*.entity.ts'],
  migrations: ['src/database/migrations/*.ts'],
  synchronize: false,
});
