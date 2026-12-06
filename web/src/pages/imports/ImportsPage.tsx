import { Flex, Heading } from '@radix-ui/themes';
import { CsvUploadPanel } from './components/CsvUploadPanel';
import { ImportHistoryPanel } from './components/ImportHistoryPanel';
import { useImportHistory } from './hooks/useImportHistory';

export function ImportsPage() {
  const history = useImportHistory();

  return (
    <Flex direction="column" gap="5">
      <Heading as="h1" size={{ initial: '7', sm: '8' }} weight="bold">
        Imports
      </Heading>
      <CsvUploadPanel onAccepted={history.trackImport} />
      <ImportHistoryPanel history={history} />
    </Flex>
  );
}
