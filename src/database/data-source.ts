import 'reflect-metadata';
import { fileURLToPath } from 'node:url';
import { DataSource, type DataSourceOptions } from 'typeorm';
import { CustomerEntity } from './entities/customer.entity.js';
import { ImportEntity } from './entities/import.entity.js';
import { ImportErrorEntity } from './entities/import-error.entity.js';

export const WORKER_DATA_SOURCE = 'worker';

export const dataSourceOptions = {
  type: 'postgres',
  entities: [ImportEntity, CustomerEntity, ImportErrorEntity],
  migrations: [fileURLToPath(new URL('./migrations/*.js', import.meta.url))],
  migrationsTableName: 'schema_migrations',
  migrationsTransactionMode: 'all',
  synchronize: false,
  extra: { connectionTimeoutMillis: 5_000 },
} satisfies DataSourceOptions;

export const dataSource = new DataSource(dataSourceOptions);
