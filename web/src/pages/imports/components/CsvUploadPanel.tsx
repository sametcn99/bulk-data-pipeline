import { ExclamationTriangleIcon, UploadIcon } from '@radix-ui/react-icons';
import {
  Box,
  Button,
  Callout,
  Card,
  Flex,
  Heading,
  Progress,
  Text,
} from '@radix-ui/themes';
import { FilePicker } from '../../../components/FilePicker';
import { theme } from '../../../theme';
import { useCsvUpload } from '../hooks/useCsvUpload';
import { UploadImportStatus } from './UploadImportStatus';

export function CsvUploadPanel({
  onAccepted,
}: {
  onAccepted: (id: string) => void;
}) {
  const { file, result, selectFile, submit } = useCsvUpload(onAccepted);
  const uploading =
    result.kind === 'uploading' || result.kind === 'awaitingResponse';

  return (
    <Card size="3">
      <Flex direction="column" gap="4">
        <Flex direction="column" gap="1">
          <Heading as="h2" size="4">
            Upload a CSV
          </Heading>
          <Text size="2" color="gray">
            Up to 512 MiB.
          </Text>
        </Flex>
        <Box asChild>
          <form
            aria-label="Upload a CSV"
            aria-busy={uploading}
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <Flex
              direction={{ initial: 'column', sm: 'row' }}
              align={{ initial: 'stretch', sm: 'center' }}
              justify="between"
              gap="3"
            >
              <FilePicker
                file={file}
                onFileChange={selectFile}
                disabled={uploading}
              />
              <Button
                type="submit"
                loading={uploading}
                disabled={!file}
                aria-label={uploading ? 'Uploading' : 'Upload'}
              >
                <UploadIcon aria-hidden="true" />
                {uploading ? 'Uploading…' : 'Upload'}
              </Button>
            </Flex>
          </form>
        </Box>
        {(result.kind === 'uploading' ||
          result.kind === 'awaitingResponse') && (
          <Flex direction="column" gap="2">
            <Flex align="center" justify="between" gap="2" wrap="wrap">
              <Text role="status" size="2">
                {result.kind === 'uploading'
                  ? 'Uploading file…'
                  : 'File uploaded; waiting for the server response…'}
              </Text>
              {result.kind === 'uploading' && result.percent !== null && (
                <Text size="2">%{result.percent}</Text>
              )}
            </Flex>
            {result.kind === 'uploading' && (
              <Progress
                aria-label="File upload progress"
                value={result.percent}
              />
            )}
          </Flex>
        )}
        {result.kind === 'failed' && (
          <Callout.Root color={theme.statusColors.failed} role="alert">
            <Callout.Icon>
              <ExclamationTriangleIcon />
            </Callout.Icon>
            <Callout.Text>{result.message}</Callout.Text>
          </Callout.Root>
        )}
        {result.kind === 'accepted' && (
          <UploadImportStatus importId={result.importId} />
        )}
      </Flex>
    </Card>
  );
}
