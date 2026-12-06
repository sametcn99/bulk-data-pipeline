import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { PoolClient } from 'pg';
import { from as copyFrom } from 'pg-copy-streams';
import type { QueryRunner } from 'typeorm';
import { CustomerEntity } from '../../database/entities/customer.entity.js';
import type { CsvFields } from '../csv/csv-reader.js';
import { formatCsvRecord } from '../csv/csv-writer.js';
import type { readImportPerformanceOptions } from '../import-performance-options.js';

type Method = ReturnType<typeof readImportPerformanceOptions>['writeMethod'];
type InsertedCustomer = { national_id: string };

const fields = [
  'customerId',
  'firstName',
  'lastName',
  'nationalId',
  'email',
  'phone',
  'birthDate',
  'createdDate',
] as const satisfies readonly (keyof CsvFields)[];
const columns =
  'customer_id, first_name, last_name, national_id, email, phone, birth_date, created_date';
const insert = `INSERT INTO customers (import_id, ${columns})`;
const conflict = 'ON CONFLICT (national_id) DO NOTHING RETURNING national_id';
const unnest = `${insert}
  SELECT $1::uuid, ${columns}
  FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[],
    $7::text[], $8::date[], $9::date[]) WITH ORDINALITY AS batch(${columns}, position)
  ORDER BY position
  ${conflict}`;

const stagingTable = 'pg_temp.bulk_data_customer_batch';
const createdStaging = new WeakSet<PoolClient>();

export async function prepareCustomerStaging(client: PoolClient) {
  if (createdStaging.has(client)) return;
  await client.query(`CREATE TEMP TABLE bulk_data_customer_batch (
    position integer, customer_id text, first_name text, last_name text,
    national_id text, email text, phone text, birth_date date, created_date date
  ) ON COMMIT DELETE ROWS`);
  createdStaging.add(client);
}

export function prepareCustomerWrite(
  runner: QueryRunner,
  client: PoolClient,
  method: Method,
  importId: string,
  customers: CsvFields[],
): () => Promise<InsertedCustomer[]> {
  if (method === 'values') {
    const [sql, parameters] = runner.manager
      .createQueryBuilder()
      .insert()
      .into(CustomerEntity)
      .values(customers.map((customer) => ({ ...customer, importId })))
      .orIgnore()
      .returning(['nationalId'])
      .updateEntity(false)
      .getQueryAndParameters();
    if (parameters.length > 65_535)
      throw new RangeError('The PostgreSQL parameter limit was exceeded.');
    return async () =>
      (await client.query<InsertedCustomer>(sql, parameters)).rows;
  }

  if (method === 'copy') {
    const rows = customers.map((customer, index) =>
      formatCsvRecord([index, ...fields.map((field) => customer[field])], '\n'),
    );
    return async () => {
      await pipeline(
        Readable.from(rows),
        client.query(
          copyFrom(
            `COPY ${stagingTable} (position, ${columns}) FROM STDIN WITH (FORMAT csv)`,
          ),
        ),
      );
      const result = await client.query<InsertedCustomer>(
        `${insert}
        SELECT $1::uuid, ${columns} FROM ${stagingTable} ORDER BY position ${conflict}`,
        [importId],
      );
      return result.rows;
    };
  }

  const parameters = [
    importId,
    ...fields.map((field) => customers.map((customer) => customer[field])),
  ];
  return async () =>
    (
      await client.query<InsertedCustomer>({
        name: 'bulk_data_customers_batch_unnest_v1',
        text: unnest,
        values: parameters,
      })
    ).rows;
}
