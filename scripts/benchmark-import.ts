import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { get } from 'node:http';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { arch, cpus, platform, release, totalmem } from 'node:os';
import { basename, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify, stripVTControlCharacters } from 'node:util';
import {
  IMPORT_CONCURRENCY,
  MAX_IMPORT_RECORDS,
} from '../src/imports/import-limits.js';
import {
  importAcceptedSchema,
  importSummarySchema,
  type ImportSummary,
} from '../src/imports/imports.contract.js';
import { readImportPerformanceOptions } from '../src/imports/import-performance-options.js';
import {
  benchmarkDirectory,
  expectedInvalidRows,
  generateBenchmarkCsv,
  type BenchmarkCsvProfile,
} from './benchmark-csv.js';

const options = readImportPerformanceOptions(process.env);
const arg = process.argv[2];
const detailSuite =
  arg === '--compare' ||
  arg === '--single' ||
  arg === '--pair' ||
  arg === '--matrix' ||
  arg === '--recovery' ||
  arg === '--recovery-late' ||
  arg === '--export' ||
  arg === '--latency';
const buildContext = resolve(process.env.BENCHMARK_CONTEXT ?? '.');
const viewersPerImport = Number(process.env.BENCHMARK_VIEWERS_PER_IMPORT ?? 0);
assert.ok(
  Number.isInteger(viewersPerImport) &&
    viewersPerImport >= 0 &&
    viewersPerImport <= 50,
);
const maxWalSize = process.env.BENCHMARK_MAX_WAL_SIZE ?? '1GB';
assert.ok(['1GB', '2GB'].includes(maxWalSize));

function p95(samples: number[]) {
  if (!samples.length) return null;
  return [...samples].sort((a, b) => a - b)[
    Math.ceil(samples.length * 0.95) - 1
  ];
}

const root = fileURLToPath(new URL('../', import.meta.url));
const runId = randomUUID().slice(0, 8);
const projectPrefix = `bulk-data-benchmark-${runId}`;
const image = projectPrefix + ':local';
const inputDirectory = new URL(projectPrefix + '/', benchmarkDirectory);
const pollIntervalMs = 500;
const memorySampleIntervalMs = 1_000;
const execFileAsync = promisify(execFile);
const config = new URL(projectPrefix + '.yaml', benchmarkDirectory);
const resultPath = process.env.BENCHMARK_RESULT_PATH
  ? pathToFileURL(resolve(process.env.BENCHMARK_RESULT_PATH))
  : new URL('results-' + runId + '.json', benchmarkDirectory);
const password = randomUUID();
const environment = {
  ...process.env,
  API_PORT: '0',
  POSTGRES_USER: 'benchmark',
  POSTGRES_DB: 'bulk_data_benchmark',
  POSTGRES_PASSWORD: randomUUID(),
  DEMO_AUTH_USERNAME: 'benchmark',
  DEMO_AUTH_PASSWORD: password,
  DEMO_ALLOWED_ORIGINS: '',
};
const headers = {
  Authorization:
    'Basic ' + Buffer.from('benchmark:' + password).toString('base64'),
};
const runAbort = new AbortController();
const cancel = () => runAbort.abort(new Error('Measurement interrupted.'));
process.once('SIGINT', cancel);
process.once('SIGTERM', cancel);

function docker(args: string[], input?: string) {
  return execFileSync('docker', args, {
    cwd: root,
    env: environment,
    encoding: 'utf8',
    input,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'inherit'],
  }).trim();
}

function compose(scenario: string, args: string[], input?: string) {
  return docker(
    [
      'compose',
      '--project-name',
      projectPrefix + '-' + scenario,
      '--env-file',
      '.env.example',
      '-f',
      'compose.yaml',
      '-f',
      fileURLToPath(config),
      ...args,
    ],
    input,
  );
}

function sql(scenario: string, query: string) {
  return compose(
    scenario,
    [
      'exec',
      '-T',
      'db',
      'sh',
      '-ec',
      'psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
    ],
    query,
  );
}

function containerId(scenario: string, service: string) {
  const id = compose(scenario, ['ps', '-q', service]);
  assert.ok(id, `${service} container was not found.`);
  return id;
}

function workerProcess(scenario: string) {
  const id = containerId(scenario, 'worker');
  return docker([
    'inspect',
    '--format',
    '{{.Id}} {{.RestartCount}} {{.State.StartedAt}}',
    id,
  ]);
}

function peakRssKiB(scenario: string, service: 'worker' | 'api'): number {
  const status = compose(scenario, [
    'exec',
    '-T',
    service,
    'sh',
    '-ec',
    'set -- $(cat /proc/1/task/1/children); test "$#" -eq 1; cat "/proc/$1/status"',
  ]);
  const match = /^VmHWM:\s+(\d+)\s+kB$/m.exec(status);
  assert.ok(match && Number(match[1]) > 0, 'Could not read worker peak RSS.');
  return Number(match[1]);
}

async function withScenario<T>(
  scenario: string,
  run: (origin: string, signal: AbortSignal) => Promise<T>,
  allowWorkerRestart = false,
) {
  runAbort.signal.throwIfAborted();
  const controller = new AbortController();
  const signal = AbortSignal.any([
    runAbort.signal,
    controller.signal,
    AbortSignal.timeout(15 * 60 * 1_000),
  ]);
  try {
    compose(scenario, [
      'up',
      '-d',
      '--no-build',
      '--wait',
      '--wait-timeout',
      '90',
      'api',
      'worker',
    ]);
    signal.throwIfAborted();
    const endpoint = compose(scenario, ['port', 'api', '3000']);
    assert.match(endpoint, /^127\.0\.0\.1:\d+$/);
    assert.equal(sql(scenario, 'SELECT count(*) FROM imports;'), '0');
    assert.equal(sql(scenario, 'SELECT count(*) FROM customers;'), '0');
    const worker = workerProcess(scenario);
    const postgresVersion = sql(scenario, 'SHOW server_version;');
    const workerBun = compose(scenario, [
      'exec',
      '-T',
      'worker',
      'bun',
      '--version',
    ]);
    const report = await run('http://' + endpoint, signal);
    if (!allowWorkerRestart) {
      assert.equal(
        workerProcess(scenario),
        worker,
        'The worker restarted during measurement.',
      );
    }
    return {
      ...report,
      peakRssKiB: peakRssKiB(scenario, 'worker'),
      apiPeakRssKiB: peakRssKiB(scenario, 'api'),
      postgresVersion,
      workerBun,
    };
  } finally {
    controller.abort();
    compose(scenario, ['down', '--volumes']);
  }
}

async function measureImport(
  origin: string,
  csv: URL,
  inputRecords: number,
  signal: AbortSignal,
  load: {
    profile?: BenchmarkCsvProfile;
    sharedIds?: boolean;
    expectedAttempt?: number;
    onProgress?: (entry: ImportSummary) => void | Promise<void>;
  } = {},
) {
  const profile = load.profile ?? 'ordered';
  const path = fileURLToPath(csv);
  const fileName = basename(path);
  const file = await openAsBlob(path, { type: 'text/csv' });
  const body = new FormData();
  body.set('file', file, fileName);

  const begin = performance.now();
  const upload = await fetch(origin + '/api/imports', {
    method: 'POST',
    headers,
    body,
    signal,
  });
  assert.equal(upload.status, 202, 'The API did not accept the file upload.');
  const { id } = importAcceptedSchema.parse(await upload.json());
  const uploadSeconds = (performance.now() - begin) / 1_000;
  let nextProgress = 100_000;
  let summary: ImportSummary;
  const summaryRequestsMs: number[] = [];
  const errorPageRequestsMs: number[] = [];
  const viewerRequestsMs: number[] = [];
  let nextViewerPollAt = 0;
  while (true) {
    const summaryStart = performance.now();
    const response = await fetch(origin + '/api/imports/' + id, {
      headers,
      signal,
    });
    assert.equal(response.status, 200, 'Could not read the import summary.');
    summary = importSummarySchema.parse(await response.json());
    if (detailSuite) summaryRequestsMs.push(performance.now() - summaryStart);
    await load.onProgress?.(summary);
    if (summary.status !== 'pending' && summary.status !== 'processing') break;
    if (summary.processedRecords >= nextProgress) {
      console.log(`${fileName}: ${summary.processedRecords} records written.`);
      nextProgress =
        (Math.floor(summary.processedRecords / 100_000) + 1) * 100_000;
    }
    if (detailSuite && !load.onProgress) {
      const probeStart = performance.now();
      const page = await fetch(
        origin + '/api/imports/' + id + '/errors?limit=25',
        { headers, signal },
      );
      assert.equal(page.status, 200);
      await page.arrayBuffer();
      errorPageRequestsMs.push(performance.now() - probeStart);
    }
    if (
      detailSuite &&
      viewersPerImport &&
      !load.onProgress &&
      performance.now() >= nextViewerPollAt
    ) {
      nextViewerPollAt = performance.now() + 2_000;
      const measurements = await Promise.all(
        Array.from({ length: viewersPerImport }, async () => {
          const start = performance.now();
          const viewerResponse = await fetch(origin + '/api/imports/' + id, {
            headers,
            signal,
          });
          assert.equal(viewerResponse.status, 200);
          await viewerResponse.arrayBuffer();
          return performance.now() - start;
        }),
      );
      viewerRequestsMs.push(...measurements);
    }
    await delay(load.onProgress ? 50 : pollIntervalMs, undefined, { signal });
  }

  const endToEndSeconds = (performance.now() - begin) / 1_000;
  assert.ok(
    summary.startedAt && summary.finishedAt,
    'Worker processing time is missing.',
  );
  const workerSeconds =
    (Date.parse(summary.finishedAt) - Date.parse(summary.startedAt)) / 1_000;
  assert.ok(workerSeconds > 0, 'Could not measure worker duration.');
  const processed = Math.min(inputRecords, MAX_IMPORT_RECORDS);
  const exceedsLimit = inputRecords > MAX_IMPORT_RECORDS;
  const invalid = expectedInvalidRows(processed, profile);
  const rejected = summary.invalidRecords + summary.duplicateRecords;
  assert.equal(
    summary.status,
    exceedsLimit ? 'failed' : rejected ? 'partially_completed' : 'completed',
  );
  assert.equal(summary.totalRecords, exceedsLimit ? null : inputRecords);
  assert.equal(summary.processedRecords, processed);
  assert.equal(summary.successfulRecords, processed - rejected);
  assert.equal(summary.invalidRecords, invalid);
  if (!load.sharedIds) assert.equal(summary.duplicateRecords, 0);
  assert.equal(
    summary.failureCode,
    exceedsLimit ? 'CSV_TOO_MANY_RECORDS' : null,
  );
  assert.equal(
    summary.failureLineNumber,
    exceedsLimit ? inputRecords + 1 : null,
  );

  console.log(
    `${fileName}: ${summary.status}, ${processed} records, ${endToEndSeconds.toFixed(2)} s.`,
  );
  return {
    inputRecords,
    fileBytes: file.size,
    uploadSeconds,
    endToEndSeconds,
    workerSeconds,
    rowsPerSecond: processed / endToEndSeconds,
    workerRowsPerSecond: processed / workerSeconds,
    summary,
    ...(detailSuite
      ? {
          queueWaitMs:
            Date.parse(summary.startedAt!) - Date.parse(summary.uploadedAt),
          summaryRequestsMs,
          errorPageRequestsMs,
          viewerRequestsMs,
          expectedAttempt: load.expectedAttempt ?? 1,
        }
      : {}),
  };
}

type DatabaseImport = {
  customers: number;
  rowErrors: number;
  checkpoint: number;
  attempt: number;
};

function verifyDatabase(
  scenario: string,
  transfers: Awaited<ReturnType<typeof measureImport>>[],
  preloaded = false,
) {
  const rows: Record<string, DatabaseImport> = JSON.parse(
    sql(
      scenario,
      `WITH customer_counts AS (
        SELECT import_id, count(*) AS count FROM customers GROUP BY import_id
      ), error_counts AS (
        SELECT import_id, count(*) AS count FROM import_errors GROUP BY import_id
      )
      SELECT json_object_agg(i.id, json_build_object(
        'customers', COALESCE(c.count, 0),
        'rowErrors', COALESCE(e.count, 0),
        'checkpoint', i.last_record_number,
        'attempt', i.active_attempt
      )) FROM imports i
      LEFT JOIN customer_counts c ON c.import_id = i.id
      LEFT JOIN error_counts e ON e.import_id = i.id;`,
    ),
  );
  assert.equal(Object.keys(rows).length, transfers.length + Number(preloaded));
  return transfers.map((transfer) => {
    const db = rows[transfer.summary.id];
    assert.deepEqual(db, {
      customers: transfer.summary.successfulRecords,
      rowErrors:
        transfer.summary.invalidRecords + transfer.summary.duplicateRecords,
      checkpoint: transfer.summary.processedRecords + 1,
      attempt: transfer.expectedAttempt ?? 1,
    });
    return { ...transfer, db };
  });
}

async function measure(count: number) {
  runAbort.signal.throwIfAborted();
  const csv = await generateBenchmarkCsv(count, inputDirectory);
  const scenario = String(count);
  return withScenario(scenario, async (origin, signal) => {
    const transfer = await measureImport(origin, csv, count, signal);
    return verifyDatabase(scenario, [transfer])[0];
  });
}

function postgresUsage(scenario: string, id: string) {
  const cpu = docker(['exec', id, 'cat', '/sys/fs/cgroup/cpu.stat']);
  const usage = /^usage_usec (\d+)$/m.exec(cpu);
  assert.ok(usage, 'Could not read PostgreSQL CPU time.');
  const blocks: { read: number; hit: number } = JSON.parse(
    sql(
      scenario,
      `SELECT json_build_object('read', blks_read, 'hit', blks_hit)
       FROM pg_stat_database WHERE datname = current_database();`,
    ),
  );
  return { cpuMicroseconds: Number(usage[1]), blocks };
}

async function samplePeakMemory(
  ids: string[],
  signal: AbortSignal,
  locks = false,
) {
  let peak = 0;
  let samples = 0;
  let lockWaitSamples = 0;
  let peakLockWaiters = 0;
  do {
    const values = await Promise.all(
      ids.map(async (id) => {
        const { stdout } = await execFileAsync(
          'docker',
          ['exec', id, 'cat', '/sys/fs/cgroup/memory.current'],
          { env: environment, timeout: 10_000 },
        );
        const bytes = Number(stdout.trim());
        assert.ok(
          Number.isSafeInteger(bytes) && bytes > 0,
          'Could not read container memory.',
        );
        return bytes;
      }),
    );
    peak = Math.max(
      peak,
      values.reduce((sum, bytes) => sum + bytes, 0),
    );
    if (locks) {
      const { stdout } = await execFileAsync(
        'docker',
        [
          'exec',
          ids[2],
          'sh',
          '-ec',
          `psql -XqAt -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock'"`,
        ],
        { env: environment, timeout: 10_000 },
      );
      const count = Number(stdout.trim());
      assert.ok(Number.isSafeInteger(count) && count >= 0);
      lockWaitSamples += Number(count > 0);
      peakLockWaiters = Math.max(peakLockWaiters, count);
    }
    samples++;
    if (!signal.aborted) {
      await delay(memorySampleIntervalMs, undefined, { signal }).catch(
        (error) => {
          if (!signal.aborted) throw error;
        },
      );
    }
  } while (!signal.aborted);
  return {
    sampledPeakContainerMemoryBytes: peak,
    memorySamples: samples,
    ...(locks ? { lockWaitSamples, peakLockWaiters } : {}),
  };
}

type Workload = {
  name: string;
  count: number;
  files: 1 | 2;
  profile?: BenchmarkCsvProfile;
  preloaded?: boolean;
  overlap?: number;
};

const concurrentLoad: Workload = {
  name: 'concurrent',
  count: MAX_IMPORT_RECORDS,
  files: 2,
};
const singleLoad: Workload = {
  name: 'single',
  count: MAX_IMPORT_RECORDS,
  files: 1,
};

function seedDatabase(scenario: string) {
  const id = '00000000-0000-4000-8000-000000000001';
  sql(
    scenario,
    `
    INSERT INTO imports (id, storage_key, file_name, file_size_bytes, status,
      started_at, finished_at, active_attempt, processed_records, successful_records,
      last_record_number, total_records)
    VALUES ('${id}', '${id}.csv', 'sentetik.csv', 1, 'completed',
      clock_timestamp(), clock_timestamp(), 1, 1000000, 1000000, 1000001, 1000000);
    INSERT INTO customers (import_id, customer_id, first_name, last_name, national_id,
      email, phone, birth_date, created_date)
    SELECT '${id}', 'SEED-' || n, 'Synthetic', 'Customer', (80000000000 + n)::text,
      'seed@example.test', '+12025550100', DATE '1990-01-01', DATE '2020-01-01'
    FROM generate_series(1, 1000000) AS n;
    ANALYZE customers;
  `,
  );
}

function walPosition(scenario: string) {
  return Number(
    sql(scenario, "SELECT pg_current_wal_insert_lsn() - '0/0'::pg_lsn;"),
  );
}

function databaseIo(scenario: string) {
  return JSON.parse(
    sql(
      scenario,
      `
    SELECT json_build_object('readBytes', COALESCE(sum(read_bytes), 0),
      'writeBytes', COALESCE(sum(write_bytes), 0), 'fsyncMs', COALESCE(sum(fsync_time), 0))
    FROM pg_stat_io WHERE backend_type IN ('client backend', 'checkpointer', 'background writer');
  `,
    ),
  ) as { readBytes: number; writeBytes: number; fsyncMs: number };
}

function sqlProfile(scenario: string) {
  return JSON.parse(
    sql(
      scenario,
      `
    SELECT COALESCE(json_agg(q), '[]'::json) FROM (
      SELECT CASE
        WHEN query LIKE 'INSERT INTO %customers%' THEN 'customerInsert'
        WHEN query LIKE 'COPY pg_temp.bulk_data_customer_batch%' THEN 'stagingCopy'
        WHEN query LIKE 'UPDATE %imports%processed_records%' THEN 'checkpoint'
        WHEN query LIKE '%FOR UPDATE' THEN 'rowLock'
        ELSE 'transaction'
      END AS phase, sum(calls) AS calls, sum(plans) AS plans, sum(total_plan_time) AS "planMs",
        sum(total_exec_time) AS "executionMs", sum(shared_blks_hit) AS "blockHits",
        sum(shared_blks_read) AS "blockReads", sum(wal_bytes) AS "walBytes"
      FROM pg_stat_statements WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
        AND (query LIKE 'INSERT INTO %customers%' OR query LIKE 'COPY pg_temp.bulk_data_customer_batch%'
          OR query LIKE 'UPDATE %imports%processed_records%' OR query LIKE '%FOR UPDATE'
          OR query LIKE 'COMMIT')
      GROUP BY 1 ORDER BY 1
    ) AS q;
  `,
    ),
  ) as { phase: string; planMs: number; executionMs: number }[];
}

function databaseHealth(scenario: string) {
  return JSON.parse(
    sql(
      scenario,
      `
    SELECT json_build_object(
      'deadlocks', (SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()),
      'requestedCheckpoints', (SELECT num_requested FROM pg_stat_checkpointer),
      'timedCheckpoints', (SELECT num_timed FROM pg_stat_checkpointer),
      'importsUpdates', (SELECT n_tup_upd FROM pg_stat_user_tables WHERE relname = 'imports'),
      'importsHotUpdates', (SELECT n_tup_hot_upd FROM pg_stat_user_tables WHERE relname = 'imports'),
      'fsync', current_setting('fsync'),
      'fullPageWrites', current_setting('full_page_writes')
    );
  `,
    ),
  ) as {
    deadlocks: number;
    requestedCheckpoints: number;
    timedCheckpoints: number;
    importsUpdates: number;
    importsHotUpdates: number;
    fsync: string;
    fullPageWrites: string;
  };
}

function readWorkerProfiles(scenario: string) {
  return stripVTControlCharacters(
    compose(scenario, ['logs', '--no-color', 'worker']),
  )
    .split('\n')
    .flatMap((line) => {
      const offset = line.indexOf('IMPORT_BATCH_PROFILE ');
      return offset === -1
        ? []
        : [
            JSON.parse(line.slice(offset + 'IMPORT_BATCH_PROFILE '.length)) as {
              phases: Record<string, { p95Ms: number } | undefined>;
            },
          ];
    });
}

async function measureErrorDownload(
  origin: string,
  importId: string,
  expectedErrors: number,
  signal: AbortSignal,
) {
  const url = origin + '/api/imports/' + importId;
  const abort = new AbortController();
  const pending = await fetch(url + '/errors.csv', {
    headers,
    signal: AbortSignal.any([signal, abort.signal]),
  });
  assert.equal(pending.status, 200);
  const interrupted = pending.body!.getReader();
  assert.equal((await interrupted.read()).done, false);
  abort.abort();
  await interrupted.cancel().catch(() => {});

  const latency: number[] = [];
  const downloadDone = new AbortController();
  const probe = (async () => {
    while (!downloadDone.signal.aborted) {
      const start = performance.now();
      const response = await fetch(url, { headers, signal });
      assert.equal(response.status, 200);
      await response.arrayBuffer();
      latency.push(performance.now() - start);
      await delay(25, undefined, { signal: downloadDone.signal }).catch(
        (error) => {
          if (!downloadDone.signal.aborted) throw error;
        },
      );
    }
  })();
  void probe.catch(() => {});
  try {
    const begin = performance.now();
    const response = await fetch(url + '/errors.csv', { headers, signal });
    assert.equal(response.status, 200);
    const reader = response.body!.getReader();
    const first = await reader.read();
    assert.equal(first.done, false);
    const ttfbMs = performance.now() - begin;
    let bytes = 0;
    let lines = 0;
    function inspectChunk(value: Uint8Array) {
      bytes += value.byteLength;
      const buffer = Buffer.from(
        value.buffer,
        value.byteOffset,
        value.byteLength,
      );
      for (
        let index = buffer.indexOf(10);
        index !== -1;
        index = buffer.indexOf(10, index + 1)
      )
        lines++;
    }
    inspectChunk(first.value!);
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      inspectChunk(chunk.value);
    }
    const totalMs = performance.now() - begin;
    assert.equal(lines, expectedErrors + 1);
    return {
      bytes,
      rows: lines - 1,
      ttfbMs,
      totalMs,
      concurrentSummaryRequestsMs: latency,
    };
  } finally {
    downloadDone.abort();
    await probe;
  }
}

async function measureWorkload({
  name,
  count,
  files,
  profile = 'ordered',
  preloaded = false,
  overlap = 0,
}: Workload) {
  runAbort.signal.throwIfAborted();
  const inputs = await Promise.all(
    Array.from({ length: files }, (_, i) =>
      generateBenchmarkCsv(
        count,
        inputDirectory,
        i * (count - overlap),
        profile,
      ),
    ),
  );
  return withScenario(name, async (origin, parentSignal) => {
    if (preloaded) seedDatabase(name);
    if (detailSuite)
      sql(
        name,
        'CREATE EXTENSION pg_stat_statements; SELECT pg_stat_statements_reset();',
      );
    const databaseId = containerId(name, 'db');
    const containers = [
      containerId(name, 'api'),
      containerId(name, 'worker'),
      databaseId,
    ];
    const before = postgresUsage(name, databaseId);
    const ioBefore = detailSuite ? databaseIo(name) : undefined;
    const healthBefore = detailSuite ? databaseHealth(name) : undefined;
    const walBefore = detailSuite ? walPosition(name) : 0;
    const stopTransfers = new AbortController();
    const stopSampling = new AbortController();
    const signal = AbortSignal.any([parentSignal, stopTransfers.signal]);
    const begin = performance.now();
    const transfers = inputs.map((file) =>
      measureImport(origin, file, count, signal, {
        profile,
        sharedIds: overlap > 0,
      }),
    );
    const completed = Promise.all(transfers)
      .then((results) => ({
        results,
        elapsed: (performance.now() - begin) / 1_000,
      }))
      .finally(() => stopSampling.abort());
    const sampling = samplePeakMemory(
      containers,
      stopSampling.signal,
      detailSuite,
    );
    try {
      const [{ results, elapsed }, memory] = await Promise.all([
        completed,
        sampling,
      ]);
      const after = postgresUsage(name, databaseId);
      const walBytes = detailSuite ? walPosition(name) - walBefore : undefined;
      const ioAfter = detailSuite ? databaseIo(name) : undefined;
      const healthAfter = detailSuite ? databaseHealth(name) : undefined;
      const statements = detailSuite ? sqlProfile(name) : undefined;
      const starts = results.map(({ summary }) =>
        Date.parse(summary.startedAt!),
      );
      const finishes = results.map(({ summary }) =>
        Date.parse(summary.finishedAt!),
      );
      const overlapSeconds =
        files > 1 ? (Math.min(...finishes) - Math.max(...starts)) / 1_000 : 0;
      if (files > 1)
        assert.ok(
          overlapSeconds > 0,
          'The two file processing intervals did not overlap.',
        );

      const imports = verifyDatabase(name, results, preloaded);
      const totalCustomers = imports.reduce(
        (sum, entry) => sum + entry.db.customers,
        0,
      );
      const expectedInvalid = files * expectedInvalidRows(count, profile);
      assert.equal(totalCustomers, files * count - expectedInvalid - overlap);
      if (expectedInvalid) {
        assert.equal(
          Number(
            sql(
              name,
              `SELECT count(*) FROM import_errors
          WHERE category = 'invalid' AND line_number = record_number
            AND reason_codes = ARRAY['EMAIL_INVALID_FORMAT'];`,
            ),
          ),
          expectedInvalid,
        );
      }
      const first = imports[0];
      const exportReport =
        expectedInvalid || overlap
          ? await measureErrorDownload(
              origin,
              first.summary.id,
              first.db.rowErrors,
              signal,
            )
          : undefined;

      const postgres = {
        cpuSeconds:
          (after.cpuMicroseconds - before.cpuMicroseconds) / 1_000_000,
        blocksRead: after.blocks.read - before.blocks.read,
        blocksHit: after.blocks.hit - before.blocks.hit,
        ...(ioBefore && ioAfter
          ? {
              io: {
                readBytes: ioAfter.readBytes - ioBefore.readBytes,
                writeBytes: ioAfter.writeBytes - ioBefore.writeBytes,
                fsyncMs: ioAfter.fsyncMs - ioBefore.fsyncMs,
              },
              walBytes,
              walBytesPerRecord: walBytes! / (files * count),
              statements,
            }
          : {}),
        ...(healthBefore && healthAfter
          ? {
              health: {
                deadlocks: healthAfter.deadlocks - healthBefore.deadlocks,
                requestedCheckpoints:
                  healthAfter.requestedCheckpoints -
                  healthBefore.requestedCheckpoints,
                timedCheckpoints:
                  healthAfter.timedCheckpoints - healthBefore.timedCheckpoints,
                importsUpdates:
                  healthAfter.importsUpdates - healthBefore.importsUpdates,
                importsHotUpdates:
                  healthAfter.importsHotUpdates -
                  healthBefore.importsHotUpdates,
                fsync: healthAfter.fsync,
                fullPageWrites: healthAfter.fullPageWrites,
              },
            }
          : {}),
      };
      const summaryMs = imports.flatMap(
        (entry) => entry.summaryRequestsMs ?? [],
      );
      assert.ok(
        postgres.cpuSeconds > 0 &&
          postgres.blocksRead >= 0 &&
          postgres.blocksHit >= 0,
        'Could not measure PostgreSQL resource counters.',
      );
      const errorPageMs = imports.flatMap(
        (entry) => entry.errorPageRequestsMs ?? [],
      );
      const viewerMs = imports.flatMap((entry) => entry.viewerRequestsMs ?? []);
      return {
        totalCustomers,
        endToEndSeconds: elapsed,
        overlapSeconds,
        rowsPerSecond: (files * count) / elapsed,
        ...memory,
        memorySampleIntervalMs,
        postgres,
        ...(detailSuite
          ? {
              profile,
              preloaded,
              overlappedIds: overlap,
              workerProfiles: readWorkerProfiles(name),
              api: {
                summaryP95Ms: p95(summaryMs),
                summarySamples: summaryMs.length,
                viewerP95Ms: p95(viewerMs),
                viewerSamples: viewerMs.length,
                errorPageP95Ms: p95(errorPageMs),
                errorPageSamples: errorPageMs.length,
                uploadP95Ms: p95(
                  imports.map((entry) => entry.uploadSeconds * 1_000),
                ),
                uploadSamples: imports.length,
                queueWaitP95Ms: p95(imports.map((entry) => entry.queueWaitMs!)),
              },
              exportReport,
            }
          : {}),
        imports,
      };
    } finally {
      stopTransfers.abort();
      stopSampling.abort();
      await Promise.allSettled([...transfers, sampling, completed]);
    }
  });
}

async function measureRecovery(
  scenario: string,
  count: number,
  threshold: number,
) {
  const csv = await generateBenchmarkCsv(count, inputDirectory);
  return withScenario(
    scenario,
    async (origin, signal) => {
      sql(
        scenario,
        `
      CREATE TABLE benchmark_recovery (phase text PRIMARY KEY, seen_at timestamptz DEFAULT clock_timestamp());
      CREATE FUNCTION benchmark_recovery_update() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.active_attempt > OLD.active_attempt AND NEW.active_attempt = 2 THEN
          INSERT INTO benchmark_recovery (phase) VALUES ('claim') ON CONFLICT DO NOTHING;
        ELSIF NEW.active_attempt = 2 AND NEW.processed_records > OLD.processed_records THEN
          INSERT INTO benchmark_recovery (phase) VALUES ('commit') ON CONFLICT DO NOTHING;
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER benchmark_recovery_update AFTER UPDATE ON imports
        FOR EACH ROW EXECUTE FUNCTION benchmark_recovery_update();
    `,
      );
      let interruptedAt: number | undefined;
      let committedBeforeRestart: number | undefined;
      const id = containerId(scenario, 'worker');
      const transfer = await measureImport(origin, csv, count, signal, {
        expectedAttempt: 2,
        onProgress(entry) {
          if (
            interruptedAt !== undefined ||
            entry.status !== 'processing' ||
            entry.processedRecords < threshold
          )
            return;
          interruptedAt = Date.now();
          docker(['kill', '--signal', 'KILL', id]);
          committedBeforeRestart = Number(
            sql(scenario, 'SELECT processed_records FROM imports;'),
          );
          assert.ok(
            committedBeforeRestart >= threshold &&
              committedBeforeRestart < count,
          );
          compose(scenario, ['start', 'worker']);
        },
      });
      assert.ok(
        interruptedAt !== undefined && committedBeforeRestart !== undefined,
      );
      const [verified] = verifyDatabase(scenario, [transfer]);
      const timings = JSON.parse(
        sql(
          scenario,
          `
      SELECT json_object_agg(phase, extract(epoch FROM seen_at) * 1000) FROM benchmark_recovery;
    `,
        ),
      ) as Record<'claim' | 'commit', number>;
      const claimAfterKillMs = timings.claim - interruptedAt;
      const firstCommitAfterClaimMs = timings.commit - timings.claim;
      assert.ok(claimAfterKillMs > 0 && firstCommitAfterClaimMs > 0);
      return {
        count,
        threshold,
        committedBeforeRestart,
        claimAfterKillMs,
        firstCommitAfterClaimMs,
        transfer: verified,
      };
    },
    true,
  );
}

function getAsset(
  origin: string,
  path: string,
  encoding: string,
  signal: AbortSignal,
) {
  return new Promise<{
    bytes: number;
    contentEncoding?: string;
    cacheControl?: string;
  }>((done, fail) => {
    get(
      origin + path,
      { signal, headers: { ...headers, 'Accept-Encoding': encoding } },
      (response) => {
        let bytes = 0;
        response.on('data', (chunk: Buffer) => {
          bytes += chunk.byteLength;
        });
        response.on('error', fail);
        response.on('end', () => {
          if (response.statusCode !== 200) {
            fail(
              new Error(`Could not fetch static file: ${response.statusCode}`),
            );
          } else {
            done({
              bytes,
              contentEncoding: response.headers['content-encoding'],
              cacheControl: response.headers['cache-control'],
            });
          }
        });
      },
    ).on('error', fail);
  });
}

async function measureLatency() {
  const count = 10_000;
  const files = await Promise.all(
    Array.from({ length: 12 }, (_, index) =>
      generateBenchmarkCsv(count, inputDirectory, index * count),
    ),
  );
  return withScenario('latency', async (origin, signal) => {
    const results: Awaited<ReturnType<typeof measureImport>>[] = [];
    for (const file of files)
      results.push(await measureImport(origin, file, count, signal));
    verifyDatabase('latency', results);

    const response = await fetch(origin, { headers, signal });
    assert.equal(response.status, 200);
    const home = await response.text();
    const paths = [
      ...home.matchAll(/["'](\/assets\/[^"']+\.(?:css|js))["']/g),
    ].map((match) => match[1]);
    assert.ok(paths.length >= 2);
    const assets = await Promise.all(
      paths.map(async (path) => ({
        path,
        identity: await getAsset(origin, path, 'identity', signal),
        gzip: await getAsset(origin, path, 'gzip', signal),
        brotli: await getAsset(origin, path, 'br', signal),
      })),
    );
    return {
      samples: results.length,
      queueWaitMs: results.map((entry) => entry.queueWaitMs!),
      queueWaitP95Ms: p95(results.map((entry) => entry.queueWaitMs!)),
      uploadP95Ms: p95(results.map((entry) => entry.uploadSeconds * 1_000)),
      assets,
    };
  });
}

function createReport() {
  return {
    measuredAt: new Date().toISOString(),
    environment: {
      os: platform(),
      kernel: release(),
      arch: arch(),
      cpu: cpus()[0]?.model,
      logicalCpus: cpus().length,
      ramBytes: totalmem(),
      bun: process.versions.bun,
      docker: docker(['version', '--format', '{{.Server.Version}}']),
      compose: docker(['compose', 'version', '--short']),
      imageId: docker(['image', 'inspect', '--format', '{{.Id}}', image]),
      batchSize: options.batchSize,
      writeMethod: options.writeMethod,
      reportPageSize: options.reportPageSize,
      concurrency: IMPORT_CONCURRENCY,
      pollIntervalMs,
      viewersPerImport,
      maxWalSize,
    },
    runs: [] as Awaited<ReturnType<typeof measure>>[],
    concurrent: undefined as
      Awaited<ReturnType<typeof measureWorkload>> | undefined,
    workloads: {} as Record<
      string,
      Awaited<ReturnType<typeof measureWorkload>>
    >,
    recovery: {} as Record<string, Awaited<ReturnType<typeof measureRecovery>>>,
    latency: undefined as
      Awaited<ReturnType<typeof measureLatency>> | undefined,
  };
}

export type ImportBenchmarkReport = ReturnType<typeof createReport>;

async function main() {
  const args = process.argv.slice(2);
  const withConcurrent = arg === '--with-concurrent';
  assert.ok(
    args.length === 0 || (args.length === 1 && (withConcurrent || detailSuite)),
    'Usage: bun run bench:import [--with-concurrent | --compare | --single | --pair | --matrix | --recovery | --recovery-late | --export | --latency]',
  );
  await mkdir(benchmarkDirectory, { recursive: true });
  const profileDb = detailSuite
    ? `  db:\n    command: ["postgres", "-c", "shared_preload_libraries=pg_stat_statements", "-c", "pg_stat_statements.track_planning=on", "-c", "track_io_timing=on", "-c", "track_wal_io_timing=on", "-c", "max_wal_size=${maxWalSize}"]\n`
    : '';
  await writeFile(
    config,
    `services:\n  api:\n    image: ${image}
    environment:
      ERROR_REPORT_PAGE_SIZE: "${options.reportPageSize}"
  worker:\n    image: ${image}
    environment:
      IMPORT_BATCH_SIZE: "${options.batchSize}"
      IMPORT_WRITE_METHOD: "${options.writeMethod}"
      IMPORT_PROFILE: "${detailSuite ? '1' : '0'}"
${profileDb}`,
  );
  let imageBuilt = false;
  try {
    docker(['build', '--target', 'runtime', '--tag', image, buildContext]);
    imageBuilt = true;
    const report = createReport();
    for (const count of detailSuite
      ? []
      : [10_000, MAX_IMPORT_RECORDS, MAX_IMPORT_RECORDS + 1]) {
      report.runs.push(await measure(count));
      await writeFile(resultPath, JSON.stringify(report, null, 2) + '\n');
    }
    if (withConcurrent) {
      report.concurrent = await measureWorkload(concurrentLoad);
      await writeFile(resultPath, JSON.stringify(report, null, 2) + '\n');
    }
    const matrix: Workload[] = [
      {
        ...singleLoad,
        name: 'random-single',
        profile: 'shuffled',
        preloaded: true,
      },
      {
        ...concurrentLoad,
        name: 'random-pair',
        profile: 'shuffled',
        preloaded: true,
      },
      {
        name: 'overlap',
        count: 200_000,
        files: 2,
        profile: 'shuffled',
        overlap: 40_000,
      },
      { name: 'mixed', count: 200_000, files: 2, profile: 'mixed' },
      { name: 'invalid', count: 200_000, files: 2, profile: 'invalid' },
      { name: 'wide', count: 40_000, files: 2, profile: 'wide' },
    ];
    const workloads =
      arg === '--matrix'
        ? matrix
        : arg === '--compare'
          ? [singleLoad, concurrentLoad]
          : arg === '--single'
            ? [singleLoad]
            : arg === '--pair'
              ? [concurrentLoad]
              : arg === '--export'
                ? matrix.filter(({ name }) => name === 'invalid')
                : [];
    for (const workload of workloads) {
      report.workloads[workload.name] = await measureWorkload(workload);
      await writeFile(resultPath, JSON.stringify(report, null, 2) + '\n');
    }
    if (arg === '--latency') {
      report.latency = await measureLatency();
      await writeFile(resultPath, JSON.stringify(report, null, 2) + '\n');
    }
    if (arg === '--recovery' || arg === '--recovery-late') {
      if (arg === '--recovery') {
        report.recovery.early = await measureRecovery(
          'recovery-early',
          100_000,
          1_000,
        );
        await writeFile(resultPath, JSON.stringify(report, null, 2) + '\n');
      }
      report.recovery.late = await measureRecovery(
        'recovery-late',
        1_000_000,
        900_000,
      );
      await writeFile(resultPath, JSON.stringify(report, null, 2) + '\n');
    }
    console.log(fileURLToPath(resultPath));
  } finally {
    try {
      if (imageBuilt) docker(['image', 'rm', image]);
    } finally {
      await Promise.all([
        rm(config, { force: true }),
        rm(inputDirectory, { recursive: true, force: true }),
      ]);
    }
  }
}

await main();
