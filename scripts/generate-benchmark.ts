import { fileURLToPath } from 'node:url';
import { MAX_IMPORT_RECORDS } from '../src/imports/import-limits.js';
import { generateBenchmarkCsv, samplesDirectory } from './benchmark-csv.js';

const argument = process.argv[2] ?? String(MAX_IMPORT_RECORDS);
if (process.argv.length > 3 || !/^[1-9][0-9]{0,6}$/.test(argument)) {
  throw new Error('Usage: bun run bench:generate [record-count]');
}
const count = Number(argument);
const file = await generateBenchmarkCsv(
  count,
  count === MAX_IMPORT_RECORDS ? samplesDirectory : undefined,
);
console.log(fileURLToPath(file));
