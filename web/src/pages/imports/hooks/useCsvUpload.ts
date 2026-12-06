import { useEffect, useRef, useState } from 'react';
import {
  EMPTY_CSV_FILE_MESSAGE,
  INVALID_CSV_FILENAME_MESSAGE,
  isCsvFilename,
} from '../../../../../src/imports/import-file-validation';
import { MAX_IMPORT_FILE_BYTES } from '../../../../../src/imports/import-limits';
import { ApiError } from '../../../lib/api-client';
import { uploadImport } from '../actions/import-actions';

type UploadResult =
  | { kind: 'idle' }
  | { kind: 'uploading'; percent: number | null }
  | { kind: 'awaitingResponse' }
  | { kind: 'accepted'; importId: string }
  | { kind: 'failed'; message: string };

export function useCsvUpload(onAccepted: (id: string) => void) {
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<UploadResult>({ kind: 'idle' });
  const active = useRef<AbortController>(null);

  useEffect(() => () => active.current?.abort(), []);

  function selectFile(selected: File) {
    const error = selectedFileError(selected);
    if (error) {
      setFile(null);
      setResult({ kind: 'failed', message: error });
      return;
    }
    setFile(selected);
    setResult({ kind: 'idle' });
  }

  async function submit() {
    if (!file || active.current) return;

    const controller = new AbortController();
    active.current = controller;
    setResult({ kind: 'uploading', percent: null });
    try {
      const { id } = await uploadImport(file, controller.signal, (progress) => {
        if (controller.signal.aborted) return;
        setResult(
          progress.sent
            ? { kind: 'awaitingResponse' }
            : { kind: 'uploading', percent: progress.percent },
        );
      });
      if (controller.signal.aborted) return;
      setFile(null);
      setResult({ kind: 'accepted', importId: id });
      onAccepted(id);
    } catch (error) {
      if (controller.signal.aborted) return;
      setResult({
        kind: 'failed',
        message:
          error instanceof ApiError
            ? error.message
            : 'The CSV file could not be uploaded.',
      });
    } finally {
      active.current = null;
    }
  }

  return { file, result, selectFile, submit };
}

function selectedFileError(file: File): string | null {
  if (!isCsvFilename(file.name)) return INVALID_CSV_FILENAME_MESSAGE;
  if (file.size === 0) return EMPTY_CSV_FILE_MESSAGE;
  if (file.size > MAX_IMPORT_FILE_BYTES)
    return 'The file cannot exceed 512 MiB.';
  return null;
}
