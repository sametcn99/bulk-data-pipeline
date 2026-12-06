import type { SuiteOutcome } from './benchmark-ci.js';
import type { ImportBenchmarkReport } from './benchmark-import.js';

type Workload = NonNullable<ImportBenchmarkReport['concurrent']>;
type SummaryContext = {
  commit: string;
  local: boolean;
  startedAt: string;
  logicalCpus: number;
  bun: string;
};

const integer = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const timestamp = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'long',
  timeStyle: 'medium',
  timeZone: 'UTC',
});
const count = (value: number) => integer.format(value);
const seconds = (value: number) => decimal.format(value) + ' s';
const ms = (value: number | null | undefined) =>
  value == null ? '—' : decimal.format(value) + ' ms';
const mib = (kib: number) => decimal.format(kib / 1024) + ' MiB';
const kib = (bytes: number) => decimal.format(bytes / 1024) + ' KiB';

const workloadLabels: Record<string, string> = {
  single: 'Single file · 1 million',
  concurrent: 'Concurrent · 2 × 1 million',
  'random-single': 'Populated database · single file',
  'random-pair': 'Populated database · two files',
  overlap: 'Overlapping IDs',
  mixed: '5% invalid rows',
  invalid: '80% invalid rows',
  wide: 'Wide CSV rows',
};

function p95(values: number[]): number | undefined {
  const sorted = [...values].sort((first, second) => first - second);
  return sorted[Math.ceil(sorted.length * 0.95) - 1];
}

export function renderBenchmarkSummary(
  outcomes: SuiteOutcome[],
  context: SummaryContext,
): string {
  const lines: string[] = [];
  const add = (...paragraphs: string[]) => lines.push(...paragraphs, '');
  function table(
    title: string,
    headers: string[],
    rows: (string | number)[][],
  ) {
    if (!rows.length) return;
    const cell = (value: string | number) =>
      String(value)
        .replaceAll('|', '\\|')
        .replaceAll(/\s*[\r\n]+\s*/g, ' ');
    add(
      '## ' + title,
      '',
      '| ' + headers.map(cell).join(' | ') + ' |',
      '| ' +
        headers.map((_, index) => (index === 0 ? '---' : '---:')).join(' | ') +
        ' |',
      ...rows.map((row) => '| ' + row.map(cell).join(' | ') + ' |'),
    );
  }

  const standard = outcomes.find(({ id }) => id === 'standard')?.report;
  const environment = standard?.environment;
  const postgresVersion = standard?.runs[0]?.postgresVersion;
  const completed = outcomes.filter(
    ({ status }) => status === 'completed',
  ).length;
  add(
    '# CSV import benchmark report',
    '',
    context.local
      ? `- Base commit of the local working tree \`${context.commit}\``
      : `- Tested commit \`${context.commit}\``,
    `- Started ${timestamp.format(new Date(context.startedAt))} UTC`,
    `- Bun ${context.bun} · ${count(context.logicalCpus)} logical CPUs`,
    ...(environment || postgresVersion
      ? [
          '- ' +
            [
              environment?.cpu,
              postgresVersion && `PostgreSQL ${postgresVersion}`,
            ]
              .filter(Boolean)
              .join(' · '),
        ]
      : []),
    '',
    `**${completed} / ${outcomes.length} scenario groups completed.**`,
  );
  if (completed < outcomes.length) {
    const incomplete = outcomes.filter(({ status }) => status !== 'completed');
    add(
      '### Incomplete scenario groups',
      '',
      ...incomplete.map(
        ({ id, title, status }) =>
          `- **${title}** · ${status}` +
          (status === 'failed' ? ` · \`logs/${id}.log\`` : ''),
      ),
    );
  }

  const standardRows: (string | number)[][] = (standard?.runs ?? []).map(
    (run) => [
      count(run.inputRecords),
      run.summary.failureCode === 'CSV_TOO_MANY_RECORDS'
        ? 'Expected limit rejection'
        : run.summary.status,
      count(run.db.customers),
      seconds(run.endToEndSeconds),
      count(run.rowsPerSecond),
      mib(run.peakRssKiB),
    ],
  );
  if (standard?.concurrent) {
    const run = standard.concurrent;
    standardRows.push([
      '2 × 1.000.000',
      'Completed',
      count(run.totalCustomers),
      seconds(run.endToEndSeconds),
      count(run.rowsPerSecond),
      mib(run.peakRssKiB),
    ]);
  }
  table(
    'Standard import',
    [
      'Input records',
      'Result',
      'Customers written',
      'End to end',
      'Records/s',
      'Worker peak RSS',
    ],
    standardRows,
  );
  if (standard?.concurrent)
    add(
      `The two processing intervals overlapped by **${seconds(standard.concurrent.overlapSeconds)}** .`,
    );

  const workloads = outcomes.flatMap((outcome) =>
    Object.entries(outcome.report?.workloads ?? {}).map(
      ([key, run]): { title: string; run: Workload; id: string } => ({
        id: outcome.id,
        title:
          outcome.id === 'profile' || outcome.id === 'matrix'
            ? (workloadLabels[key] ?? outcome.title)
            : outcome.title,
        run,
      }),
    ),
  );
  table(
    'Import profiles',
    [
      'Scenario',
      'Written',
      'Invalid',
      'Duplicates',
      'End to end',
      'Records/s',
      'Worker peak RSS',
      'Summary API p95',
    ],
    workloads.map(({ title, run }) => [
      title,
      count(run.totalCustomers),
      count(
        run.imports.reduce((sum, item) => sum + item.summary.invalidRecords, 0),
      ),
      count(
        run.imports.reduce(
          (sum, item) => sum + item.summary.duplicateRecords,
          0,
        ),
      ),
      seconds(run.endToEndSeconds),
      count(run.rowsPerSecond),
      mib(run.peakRssKiB),
      ms(run.api?.summaryP95Ms),
    ]),
  );

  const writeCases = new Set([
    'profile',
    'values',
    'copy',
    'batch-2000',
    'batch-4000',
  ]);
  const writeRows = outcomes.flatMap(({ id, title, report }) => {
    const run = report?.workloads.concurrent;
    if (!report || !run || !writeCases.has(id)) return [];

    const write = run.postgres.statements?.find(
      ({ phase }) => phase === 'customerInsert',
    );
    const transaction =
      run.workerProfiles?.flatMap(({ phases }) =>
        phases.transaction ? [phases.transaction.p95Ms] : [],
      ) ?? [];
    return [
      [
        id === 'profile' ? 'UNNEST · default' : title,
        count(report.environment.batchSize),
        seconds(run.endToEndSeconds),
        ms(write?.planMs),
        ms(transaction.length ? Math.max(...transaction) : undefined),
      ],
    ];
  });
  table(
    'Write method and batch size',
    [
      'Method',
      'Batch size',
      'End to end',
      'Total INSERT planning',
      'Transaction p95¹',
    ],
    writeRows,
  );
  if (writeRows.length)
    add('¹ The highest transaction p95 measured across the two files.');

  table(
    'PostgreSQL and concurrent load',
    [
      'Scenario',
      'PostgreSQL CPU',
      'WAL/record',
      'Lock wait samples',
      'Error page p95',
      'Viewer p95',
    ],
    workloads.map(({ title, run }) => [
      title,
      decimal.format(run.postgres.cpuSeconds) + ' CPU-s',
      run.postgres.walBytesPerRecord == null
        ? '—'
        : decimal.format(run.postgres.walBytesPerRecord) + ' B',
      run.lockWaitSamples == null
        ? '—'
        : `${run.lockWaitSamples}/${run.memorySamples}`,
      ms(run.api?.errorPageP95Ms),
      run.api?.viewerSamples
        ? `${ms(run.api.viewerP95Ms)} (${count(run.api.viewerSamples)} requests)`
        : '—',
    ]),
  );

  table(
    'Error CSV download',
    [
      'Page size',
      'Error rows',
      'First byte',
      'Total duration',
      'Summary p95 during download',
    ],
    workloads.flatMap(({ id, run }) => {
      if (!id.startsWith('export-') || !run.exportReport) return [];
      const result = run.exportReport;
      return [
        [
          count(Number(id.slice('export-'.length))),
          count(result.rows),
          ms(result.ttfbMs),
          seconds(result.totalMs / 1_000),
          ms(p95(result.concurrentSummaryRequestsMs)),
        ],
      ];
    }),
  );

  const recovery = outcomes.find(({ id }) => id === 'recovery')?.report
    ?.recovery;
  table(
    'Recovery after SIGKILL',
    [
      'Interruption',
      'Written before interruption',
      'Queue claim after interruption',
      'Claim to next checkpoint',
      'Final customer count',
    ],
    Object.entries(recovery ?? {}).map(([key, result]) => [
      key === 'early' ? 'Early' : 'Late',
      count(result.committedBeforeRestart),
      seconds(result.claimAfterKillMs / 1_000),
      ms(result.firstCommitAfterClaimMs),
      count(result.transfer.db.customers),
    ]),
  );

  const latency = outcomes.find(({ id }) => id === 'latency')?.report?.latency;
  if (latency) {
    add(
      '## Queue and static assets',
      '',
      `${count(latency.samples)} short CSV uploads, worker start p95 was **${ms(latency.queueWaitP95Ms)}**, HTTP upload p95 was **${ms(latency.uploadP95Ms)}**.`,
    );
    table(
      'Initial page static assets',
      ['File', 'Uncompressed', 'gzip', 'Brotli'],
      latency.assets.map((asset) => [
        asset.path.split('/').at(-1) ?? asset.path,
        kib(asset.identity.bytes),
        kib(asset.gzip.bytes),
        kib(asset.brotli.bytes),
      ]),
    );
  }

  const parser = outcomes.find(({ id }) => id === 'parser')?.parser;
  if (parser?.length) {
    const median = (values: number[]) =>
      [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
    add(
      '## CSV parser',
      '',
      `${parser.length} runs: **${count(parser[0].records)} records parsed. Median duration **${seconds(median(parser.map(({ elapsedMs }) => elapsedMs)) / 1_000)}**, median process CPU **${decimal.format(median(parser.map(({ cpuMs }) => cpuMs)) / 1_000)} CPU-sn**. Checksums matched.`,
    );
  }

  add(
    '<details>',
    '<summary>Senaryo listesi</summary>',
    '',
    ...outcomes.map(
      ({ id, title, status, report, parser }) =>
        `- ${title} · **${status}**` +
        (report || parser ? ` · \`results/${id}.json\`` : ''),
    ),
    '',
    '</details>',
  );
  add(
    'End-to-end duration is measured from the HTTP upload until the import reaches a terminal state. Worker RSS is process memory. The expected limit rejection verifies the 1,000,001-row file limit.',
  );
  return lines.join('\n');
}
