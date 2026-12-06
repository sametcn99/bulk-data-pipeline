import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  csvColumns,
  readCsv,
  type CsvFields,
} from '../src/imports/csv/csv-reader.js';
import { formatCsvRecord } from '../src/imports/csv/csv-writer.js';
import { validateCustomer } from '../src/imports/csv/validate-customer.js';
import { MAX_IMPORT_RECORDS } from '../src/imports/import-limits.js';

export const benchmarkDirectory = new URL('../.benchmark/', import.meta.url);
export const samplesDirectory = new URL('../samples/', import.meta.url);
const seedFile = new URL('customers-10000.csv', samplesDirectory);
const headers = Object.keys(csvColumns);
const keys = Object.values(csvColumns);
const chunkSize = 512;
export type BenchmarkCsvProfile =
  'ordered' | 'shuffled' | 'mixed' | 'invalid' | 'wide';

function permutationStep(count: number): number {
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  let step = Math.max(1, Math.floor(count * 0.618));
  while (gcd(count, step) !== 1) step++;
  return step;
}

export function expectedInvalidRows(
  count: number,
  profile: BenchmarkCsvProfile,
): number {
  if (profile === 'mixed' || profile === 'wide') return Math.ceil(count / 20);
  if (profile === 'invalid') return count - Math.ceil(count / 5);
  return 0;
}

type Seed = Pick<
  CsvFields,
  'firstName' | 'lastName' | 'birthDate' | 'createdDate'
>;

function buildRow(seed: Seed, index: number): CsvFields {
  return {
    ...seed,
    customerId: `measurement-${index + 1}`,
    nationalId: String(91_000_000_001 + 2 * index),
    email: `customer-${index + 1}@example.test`,
    phone: `+120255501${String(index % 100).padStart(2, '0')}`,
  };
}

async function readSeeds(): Promise<Seed[]> {
  const seeds: Seed[] = [];
  for await (const row of readCsv(createReadStream(seedFile))) {
    if (row.kind === 'invalid') {
      throw new Error(
        `customers-10000.csv, line ${row.lineNumber}: expected eight columns.`,
      );
    }
    const { firstName, lastName, birthDate, createdDate } = row.fields;
    const seed = { firstName, lastName, birthDate, createdDate };
    const validation = validateCustomer({
      ...row,
      fields: buildRow(seed, seeds.length),
    });
    if (validation.kind === 'invalid') continue;
    const { customer } = validation;
    seeds.push({
      firstName: customer.firstName,
      lastName: customer.lastName,
      birthDate: customer.birthDate,
      createdDate: customer.createdDate,
    });
  }
  if (seeds.length === 0) {
    throw new Error(
      'No usable name and date fields were found in customers-10000.csv.',
    );
  }
  return seeds;
}

function* csvChunks(
  seeds: readonly Seed[],
  count: number,
  offset: number,
  profile: BenchmarkCsvProfile,
) {
  const step = profile === 'ordered' ? 1 : permutationStep(count);
  const wideName = 'X'.repeat(7_800);
  yield formatCsvRecord(headers, '\n');
  for (let start = 0; start < count; start += chunkSize) {
    let chunk = '';
    const end = Math.min(start + chunkSize, count);
    for (let index = start; index < end; index++) {
      const fields = buildRow(
        seeds[index % seeds.length],
        offset + ((index * step) % count),
      );
      if (profile === 'wide') fields.firstName = wideName;
      if (
        ((profile === 'mixed' || profile === 'wide') && index % 20 === 0) ||
        (profile === 'invalid' && index % 5 !== 0)
      )
        fields.email = 'invalid';
      chunk += formatCsvRecord(
        keys.map((key) => fields[key]),
        '\n',
      );
    }
    yield chunk;
  }
}

export async function generateBenchmarkCsv(
  count: number,
  directory = benchmarkDirectory,
  offset = 0,
  profile: BenchmarkCsvProfile = 'ordered',
): Promise<URL> {
  if (
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > MAX_IMPORT_RECORDS + 1
  ) {
    throw new RangeError(
      'Record count must be an integer between 1 and 1,000,001.',
    );
  }
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > MAX_IMPORT_RECORDS
  ) {
    throw new RangeError('Starting position is invalid.');
  }
  const seeds = await readSeeds();
  await mkdir(directory, { recursive: true });
  const suffix =
    (offset === 0 ? '' : `-${offset}`) +
    (profile === 'ordered' ? '' : `-${profile}`);
  const target = new URL(`customers-${count}${suffix}.csv`, directory);
  const temporary = new URL(`.${randomUUID()}.csv`, directory);
  try {
    await pipeline(
      Readable.from(csvChunks(seeds, count, offset, profile), {
        objectMode: false,
      }),
      createWriteStream(temporary, { flags: 'wx' }),
    );
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
  return target;
}
