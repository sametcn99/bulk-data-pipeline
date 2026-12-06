import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { cpus, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readCsv } from '../src/imports/csv/csv-reader.js';
import { MAX_IMPORT_RECORDS } from '../src/imports/import-limits.js';
import { generateBenchmarkCsv } from './benchmark-csv.js';
import type { ImportBenchmarkReport } from './benchmark-import.js';
import { renderBenchmarkSummary } from './benchmark-summary.js';

type Shape =
  | 'standard'
  | 'compare'
  | 'pair'
  | 'matrix'
  | 'export'
  | 'recovery'
  | 'latency';
type Suite = {
  id: string;
  title: string;
  flag: string;
  shape: Shape;
  env?: Record<string, string>;
};

const suite: readonly Suite[] = [
  {
    id: 'standard',
    title: 'Standard import and record limit',
    flag: '--with-concurrent',
    shape: 'standard',
  },
  {
    id: 'profile',
    title: 'Single and concurrent import profiles',
    flag: '--compare',
    shape: 'compare',
  },
  {
    id: 'matrix',
    title: 'Populated database, overlapping IDs, and mixed CSV',
    flag: '--matrix',
    shape: 'matrix',
  },
  {
    id: 'values',
    title: 'Bulk writes · TypeORM VALUES',
    flag: '--pair',
    shape: 'pair',
    env: { IMPORT_WRITE_METHOD: 'values' },
  },
  {
    id: 'copy',
    title: 'Bulk writes · staging COPY',
    flag: '--pair',
    shape: 'pair',
    env: { IMPORT_WRITE_METHOD: 'copy' },
  },
  {
    id: 'batch-2000',
    title: 'UNNEST · batch size 2,000',
    flag: '--pair',
    shape: 'pair',
    env: { IMPORT_BATCH_SIZE: '2000' },
  },
  {
    id: 'batch-4000',
    title: 'UNNEST · batch size 4,000',
    flag: '--pair',
    shape: 'pair',
    env: { IMPORT_BATCH_SIZE: '4000' },
  },
  {
    id: 'viewers',
    title: '50 concurrent viewers',
    flag: '--pair',
    shape: 'pair',
    env: { BENCHMARK_VIEWERS_PER_IMPORT: '25' },
  },
  {
    id: 'wal-2gb',
    title: 'PostgreSQL · 2 GB WAL limit',
    flag: '--pair',
    shape: 'pair',
    env: { BENCHMARK_MAX_WAL_SIZE: '2GB' },
  },
  {
    id: 'export-100',
    title: 'Error CSV · page size 100',
    flag: '--export',
    shape: 'export',
    env: { ERROR_REPORT_PAGE_SIZE: '100' },
  },
  {
    id: 'export-500',
    title: 'Error CSV · page size 500',
    flag: '--export',
    shape: 'export',
    env: { ERROR_REPORT_PAGE_SIZE: '500' },
  },
  {
    id: 'export-1000',
    title: 'Error CSV · page size 1,000',
    flag: '--export',
    shape: 'export',
    env: { ERROR_REPORT_PAGE_SIZE: '1000' },
  },
  {
    id: 'recovery',
    title: 'Early and late SIGKILL recovery',
    flag: '--recovery',
    shape: 'recovery',
  },
  {
    id: 'latency',
    title: 'Queue latency and static assets',
    flag: '--latency',
    shape: 'latency',
  },
];

const parserCase = { id: 'parser', title: 'CSV parser · three runs' };
const root = fileURLToPath(new URL('../', import.meta.url));
const output = process.argv[2];
assert.ok(
  output && process.argv.length === 3,
  'Usage: bun run bench:ci <output-directory>',
);
const destination = resolve(output);
const resultFolder = join(destination, 'results');
const logFolder = join(destination, 'logs');
const gitCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
  cwd: root,
  encoding: 'utf8',
}).trim();
const testedCommit = process.env.BENCHMARK_SOURCE_SHA;
assert.ok(
  !testedCommit || testedCommit === gitCommit,
  'The benchmark is not running on the expected commit.',
);

type ParserMeasurement = {
  elapsedMs: number;
  cpuMs: number;
  records: number;
  checksum: number;
};

export type SuiteOutcome = {
  id: string;
  title: string;
  status: 'completed' | 'failed' | 'not run';
  report?: ImportBenchmarkReport;
  parser?: ParserMeasurement[];
};

const outcomes: SuiteOutcome[] = [...suite, parserCase].map(
  ({ id, title }) => ({
    id,
    title,
    status: 'not run',
  }),
);

function hasAllResults(shape: Shape, report: ImportBenchmarkReport) {
  switch (shape) {
    case 'standard':
      return report.runs.length === 3 && !!report.concurrent;
    case 'compare':
      return !!report.workloads.single && !!report.workloads.concurrent;
    case 'pair':
      return !!report.workloads.concurrent;
    case 'matrix':
      return [
        'random-single',
        'random-pair',
        'overlap',
        'mixed',
        'invalid',
        'wide',
      ].every((key) => !!report.workloads[key]);
    case 'export':
      return !!report.workloads.invalid?.exportReport;
    case 'recovery':
      return !!report.recovery.early && !!report.recovery.late;
    case 'latency':
      return !!report.latency;
  }
}

const interruption = new AbortController();
const interrupt = () =>
  interruption.abort(new Error('Benchmark run interrupted.'));
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);

function runImport(
  entry: Suite,
  result: string,
  logFd: number,
): Promise<boolean> {
  return new Promise((done, reject) => {
    const child = spawn(
      process.execPath,
      ['scripts/benchmark-import.ts', entry.flag],
      {
        cwd: root,
        env: {
          ...process.env,
          BENCHMARK_CONTEXT: root,
          IMPORT_BATCH_SIZE: '1000',
          IMPORT_WRITE_METHOD: 'unnest',
          ERROR_REPORT_PAGE_SIZE: '500',
          BENCHMARK_VIEWERS_PER_IMPORT: '0',
          BENCHMARK_MAX_WAL_SIZE: '1GB',
          ...entry.env,
          BENCHMARK_RESULT_PATH: result,
        },
        stdio: ['ignore', logFd, logFd],
      },
    );
    const stopChild = () => child.kill('SIGTERM');
    interruption.signal.addEventListener('abort', stopChild, { once: true });
    child.once('error', reject);
    child.once('close', (code) => {
      interruption.signal.removeEventListener('abort', stopChild);
      done(code === 0);
    });
  });
}

async function measureParser() {
  const directory = await mkdtemp(
    join(tmpdir(), 'bulk-data-benchmark-parser-'),
  );
  try {
    const input = await generateBenchmarkCsv(
      MAX_IMPORT_RECORDS,
      pathToFileURL(directory + '/'),
    );
    const results: ParserMeasurement[] = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      interruption.signal.throwIfAborted();
      let records = 0;
      let checksum = 0;
      const started = performance.now();
      const cpuStart = process.cpuUsage();
      for await (const row of readCsv(
        createReadStream(input, { signal: interruption.signal }),
      )) {
        assert.equal(row.kind, 'valid');
        assert.equal(row.recordNumber, records + 2);
        checksum =
          (Math.imul(checksum, 31) +
            row.fields.firstName.length +
            Number(row.fields.nationalId.slice(-3))) |
          0;
        records++;
      }
      const cpu = process.cpuUsage(cpuStart);
      const elapsedMs = performance.now() - started;
      assert.equal(records, MAX_IMPORT_RECORDS);
      if (results.length) assert.equal(checksum, results[0].checksum);
      results.push({
        elapsedMs,
        cpuMs: (cpu.user + cpu.system) / 1_000,
        records,
        checksum,
      });
    }
    return results;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const startedAt = new Date().toISOString();
async function saveSummary() {
  await writeFile(
    join(destination, 'summary.md'),
    renderBenchmarkSummary(outcomes, {
      commit: gitCommit,
      local: !testedCommit,
      startedAt,
      logicalCpus: cpus().length,
      bun: process.versions.bun ?? 'unknown',
    }),
  );
}

await mkdir(destination, { recursive: true });
assert.equal(
  (await readdir(destination)).length,
  0,
  'The benchmark output directory must be empty.',
);
await mkdir(resultFolder);
await mkdir(logFolder);
await saveSummary();

for (const [index, entry] of suite.entries()) {
  if (interruption.signal.aborted) break;
  const outcome = outcomes[index];
  const result = join(resultFolder, entry.id + '.json');
  const log = await open(join(logFolder, entry.id + '.log'), 'w');
  console.log('Benchmark started ·', entry.title);
  try {
    const ok = await runImport(entry, result, log.fd);
    outcome.report = JSON.parse(
      await readFile(result, 'utf8'),
    ) as ImportBenchmarkReport;
    assert.ok(
      ok && hasAllResults(entry.shape, outcome.report),
      'The benchmark produced incomplete results or failed.',
    );
    outcome.status = 'completed';
  } catch (error) {
    outcome.status = 'failed';
    await log.writeFile('\n' + String(error) + '\n');
  } finally {
    await log.close();
  }
  console.log(outcome.status, '·', entry.title);
  await saveSummary();
}

if (!interruption.signal.aborted) {
  const outcome = outcomes[suite.length];
  console.log('Benchmark started ·', outcome.title);
  try {
    outcome.parser = await measureParser();
    await writeFile(
      join(resultFolder, 'parser.json'),
      JSON.stringify(outcome.parser, null, 2) + '\n',
    );
    outcome.status = 'completed';
  } catch (error) {
    outcome.status = 'failed';
    await writeFile(join(logFolder, 'parser.log'), String(error) + '\n');
  }
  console.log(outcome.status, '·', outcome.title);
}

await saveSummary();
if (outcomes.some(({ status }) => status !== 'completed')) process.exitCode = 1;
