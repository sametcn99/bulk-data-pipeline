# Architecture

```mermaid
flowchart LR
  Browser["React interface"] --> API["NestJS API"]
  API --> DB[("PostgreSQL")]
  API --> Files["Upload volume"]
  API --> Queue["BullMQ queue"]
  Queue --> Worker["NestJS worker"]
  Worker --> DB
  Worker --> Files
  Browser --> API
```

## Import lifecycle

1. The API validates the uploaded file name, encoding, CSV header, and file size, then stores the file in a shared Docker volume.
2. The API creates an import record and enqueues its identifier in BullMQ.
3. A worker streams the CSV from disk, validates each customer record, and writes accepted records in batches.
4. Progress, rejected rows, and checkpoints are saved in PostgreSQL. Checkpoints let a worker resume an interrupted import.
5. The interface polls the API for progress and offers a downloadable CSV report when row errors are available.

## Runtime boundaries

Docker Compose exposes the API on the local machine. PostgreSQL and the worker use an internal network. The worker mounts the upload volume as read-only. The API protects application routes with demo HTTP Basic Auth; the health endpoint remains available for container checks.

The API and worker are separate processes built from the same application. BullMQ uses Redis for queued work, while PostgreSQL stores import state and customer data. Uploaded source files are retained in the shared volume so a worker can resume processing after a restart.

## Browser behavior

The React client shares import summaries through a small Zustand store and polls active imports more frequently while a browser tab is visible. The API reference is generated from NestJS OpenAPI metadata and served by Scalar at `/api/docs`.

## Data integrity

The schema enforces valid import statuses, bounded progress counters, checkpoint constraints, valid file metadata, and consistent timestamps. Customer rows require non-empty names, a valid national ID, email and phone formats, and dates in chronological order. Row-error locations must fall within the supported record range.

## Benchmarking

The benchmark scripts vary import size, concurrency, batch size, write strategy, and error-report page size. They emit local JSON and Markdown summaries under `.benchmark/`; generated output is ignored by Git. The benchmark workflow stores its report as an Actions artifact.
