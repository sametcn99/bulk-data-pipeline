import {
  BadRequestException,
  HttpException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  PayloadTooLargeException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  getMultipartBoundary,
  MaxFileSizeExceededError,
  MaxTotalSizeExceededError,
  MultipartParseError,
  parseMultipartStream,
} from '@remix-run/multipart-parser/future';
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, rename, rm } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { CsvReadError, readCsvHeader } from './csv/csv-reader.js';
import {
  EMPTY_CSV_FILE_MESSAGE,
  INVALID_CSV_FILENAME_MESSAGE,
  isCsvFilename,
} from './import-file-validation.js';

export const IMPORT_STORAGE_OPTIONS = Symbol('IMPORT_STORAGE_OPTIONS');

export interface ImportStorageOptions {
  directory: string;
  maxBytes: number;
}

interface SavedUpload {
  id: string;
  storageKey: string;
  fileName: string;
  fileSizeBytes: number;
}

@Injectable()
export class ImportStorageService {
  private readonly logger = new Logger(ImportStorageService.name);

  constructor(
    @Inject(IMPORT_STORAGE_OPTIONS)
    private readonly options: ImportStorageOptions,
  ) {}

  async save(
    request: IncomingMessage,
    signal: AbortSignal,
  ): Promise<SavedUpload> {
    const id = randomUUID();
    const temporaryKey = `.${id}.part`;
    const temporaryPath = join(this.options.directory, temporaryKey);
    const storageKey = `${id}.csv`;

    try {
      signal.throwIfAborted();
      await mkdir(this.options.directory, { recursive: true, mode: 0o750 });
      const file = await this.writeMultipart(request, temporaryPath, signal);
      if (file.fileSizeBytes === 0) {
        throw new UnprocessableEntityException({
          errorCode: 'CSV_EMPTY_FILE',
          message: EMPTY_CSV_FILE_MESSAGE,
        });
      }
      await readCsvHeader(createReadStream(temporaryPath, { signal }));
      signal.throwIfAborted();
      await rename(temporaryPath, join(this.options.directory, storageKey));
      return { id, storageKey, ...file };
    } catch (error) {
      await this.remove(temporaryKey);
      signal.throwIfAborted();

      if (error instanceof HttpException) throw error;
      if (error instanceof CsvReadError) {
        throw new UnprocessableEntityException({
          errorCode: error.code,
          message: error.message,
          lineNumber: error.lineNumber,
        });
      }

      this.logger.error(`UPLOAD_STORAGE_FAILED ${id}`);
      throw new InternalServerErrorException({
        errorCode: 'UPLOAD_STORAGE_FAILED',
        message: 'The uploaded file could not be saved.',
      });
    }
  }

  async remove(storageKey: string): Promise<void> {
    try {
      await rm(join(this.options.directory, storageKey), { force: true });
    } catch {
      this.logger.error(`UPLOAD_CLEANUP_FAILED ${storageKey}`);
    }
  }

  open(storageKey: string, byteOffset = 0): Readable {
    return createReadStream(join(this.options.directory, storageKey), {
      start: byteOffset,
    });
  }

  async identify(
    storageKey: string,
  ): Promise<{ identity: string; size: number }> {
    const metadata = await lstat(join(this.options.directory, storageKey), {
      bigint: true,
    });
    if (!metadata.isFile()) {
      throw Object.assign(new Error('The CSV must be a regular file.'), {
        code: 'EISDIR',
      });
    }
    return {
      identity: [
        metadata.dev,
        metadata.ino,
        metadata.size,
        metadata.mtimeNs,
        metadata.ctimeNs,
      ].join(':'),
      size: Number(metadata.size),
    };
  }

  private async writeMultipart(
    request: IncomingMessage,
    temporaryPath: string,
    signal: AbortSignal,
  ): Promise<Pick<SavedUpload, 'fileName' | 'fileSizeBytes'>> {
    signal.throwIfAborted();
    const boundary = getUploadBoundary(request);
    const input = request.iterator({
      destroyOnReturn: false,
    }) as AsyncIterableIterator<Uint8Array>;
    const { maxBytes } = this.options;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const next = await input.next();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      },
      async cancel() {
        await input.return?.();
      },
    });
    let savedFile: Pick<SavedUpload, 'fileName' | 'fileSizeBytes'> | undefined;

    try {
      for await (const part of parseMultipartStream(stream, {
        boundary,
        maxParts: 1,
        maxFileSize: maxBytes,
      })) {
        const disposition = part.headers['content-disposition']?.split(
          ';',
          1,
        )[0];
        const fileName = part.filename;
        if (
          disposition?.trim().toLowerCase() !== 'form-data' ||
          part.name !== 'file' ||
          fileName === undefined
        ) {
          throw invalidMultipart();
        }
        if (!isCsvFilename(fileName)) {
          throw new UnprocessableEntityException({
            errorCode: 'CSV_INVALID_FILENAME',
            message: INVALID_CSV_FILENAME_MESSAGE,
          });
        }

        const destination = createWriteStream(temporaryPath, {
          flags: 'wx',
          mode: 0o640,
        });
        await pipeline(
          Readable.from(part, { objectMode: false }),
          destination,
          { signal },
        );
        savedFile = { fileName, fileSizeBytes: destination.bytesWritten };
      }

      if (!savedFile) throw invalidMultipart();
      return savedFile;
    } catch (error) {
      signal.throwIfAborted();
      if (
        error instanceof MaxFileSizeExceededError ||
        error instanceof MaxTotalSizeExceededError
      ) {
        throw new PayloadTooLargeException({
          errorCode: 'FILE_TOO_LARGE',
          message: `The file cannot exceed ${maxBytes} bytes.`,
        });
      }
      if (error instanceof MultipartParseError) throw invalidMultipart();
      throw error;
    } finally {
      request.resume();
    }
  }
}

function getUploadBoundary(request: IncomingMessage): string {
  const contentType = request.headers['content-type'] ?? '';
  const boundary = getMultipartBoundary(contentType);
  if (!/^multipart\/form-data(?:\s*;|$)/i.test(contentType) || !boundary) {
    throw invalidMultipart();
  }
  return boundary;
}

function invalidMultipart(): BadRequestException {
  return new BadRequestException({
    errorCode: 'INVALID_MULTIPART',
    message:
      'A multipart/form-data request must contain exactly one file field.',
  });
}
