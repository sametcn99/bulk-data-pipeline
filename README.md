# Bulk Data Pipeline

[![Benchmark status](https://github.com/sametcn99/bulk-data-pipeline/actions/workflows/benchmark.yml/badge.svg?branch=main)](https://github.com/sametcn99/bulk-data-pipeline/actions/workflows/benchmark.yml) · [Latest benchmark results](https://github.com/sametcn99/bulk-data-pipeline/actions/runs/47595124384)

A small playground for experimenting with large CSV imports. It combines a NestJS API, a BullMQ worker, PostgreSQL, and a React interface to accept uploads, process records in batches, and report progress and row-level errors.

## Run locally

You need Docker Compose, Bun 1.4.4, and Node.js 24.11 or later.

```sh
cp .env.example .env
docker compose up --build -d --wait
```

Open the [web interface](http://127.0.0.1:3000/) or the [API reference](http://127.0.0.1:3000/api/docs). Demo credentials are listed in `.env.example`. Change `API_PORT` in `.env` if port 3000 is already in use.

Stop the services with `docker compose down`. Add `--volumes` to also remove the local database and uploaded files.

## Try an import

Choose a CSV file from the web interface. The sample files in `samples/` cover valid and invalid rows, duplicates, validation errors, and malformed input. A sample file uses these columns:

```csv
Customer ID,First Name,Last Name,National ID,Email,Phone,Birth Date,Created Date
```

Files must be UTF-8 encoded and comma-delimited. The upload limit is 512 MiB, and each file can contain up to 1,000,000 data records. The import page shows progress and row errors; completed imports can export an error report.

## API

| Method and path                    | Description                             |
| ---------------------------------- | --------------------------------------- |
| `POST /api/imports`                | Upload a CSV file and queue an import.  |
| `GET /api/imports`                 | List imports with cursor pagination.    |
| `GET /api/imports/{id}`            | Read import status and progress.        |
| `GET /api/imports/{id}/errors`     | List row errors with cursor pagination. |
| `GET /api/imports/{id}/errors.csv` | Download the completed import's report. |
| `GET /api/health`                  | Check API availability.                 |
| `GET /api/docs`                    | Open the Scalar API reference.          |

The web interface is served from `/` and `/imports/{id}`. All routes except the health check use the demo account's HTTP Basic Auth credentials.

## Development

Install dependencies and run the unit and end-to-end tests:

```sh
bun install --frozen-lockfile
bun run test
```

PostgreSQL-backed integration tests run in Compose:

```sh
docker compose --profile test run --rm --build tests
```

For browser tests, install Chromium and run:

```sh
bun run playwright install chromium
bun run test:browser
```

Start the Vite development server with `bun run dev:web` while the API is running.

## Benchmarks

The benchmark scripts generate synthetic records and exercise different import sizes, concurrency levels, batch settings, and error-report paths. Run the standard scenarios with:

```sh
bun run bench:generate 1000000
bun run bench:import
```

Generated large CSV files and local benchmark output stay out of version control. For additional scenarios, run `bun run bench:import --compare`, `--matrix`, `--recovery`, or `--latency`. The benchmark workflow can also be started manually from the GitHub Actions tab.

## Project layout

- `src/` — API, import pipeline, database, and worker.
- `web/` — React interface.
- `samples/` — small CSV fixtures for manual testing.
- `test/` — browser, end-to-end, and integration tests.
- `scripts/` — benchmark and browser-test helpers.
