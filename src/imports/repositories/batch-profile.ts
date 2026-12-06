import { createHistogram, type RecordableHistogram } from 'node:perf_hooks';

type Phase =
  | 'validation'
  | 'sort'
  | 'connection'
  | 'lock'
  | 'sqlBuild'
  | 'customerInsert'
  | 'checkpoint'
  | 'commit'
  | 'transaction';

export class BatchProfile {
  private readonly timings = new Map<Phase, RecordableHistogram>();

  record(phase: Phase, start: number): void {
    let histogram = this.timings.get(phase);
    if (!histogram) {
      histogram = createHistogram();
      this.timings.set(phase, histogram);
    }
    histogram.record(
      Math.max(1, Math.round((performance.now() - start) * 1_000_000)),
    );
  }

  toJSON() {
    return Object.fromEntries(
      [...this.timings].map(([name, histogram]) => [
        name,
        {
          count: histogram.count,
          meanMs: histogram.mean / 1_000_000,
          p95Ms: histogram.percentile(95) / 1_000_000,
          maxMs: histogram.max / 1_000_000,
        },
      ]),
    );
  }
}
