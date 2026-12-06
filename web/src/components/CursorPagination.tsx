import { ChevronLeftIcon, ChevronRightIcon } from '@radix-ui/react-icons';
import { Button, Flex, Text } from '@radix-ui/themes';

interface CursorPaginationProps {
  label: string;
  pageNumber: number;
  hasNextPage: boolean;
  loading: boolean;
  previousPage: () => void;
  nextPage: () => void;
}

export function CursorPagination({
  label,
  pageNumber,
  hasNextPage,
  loading,
  previousPage,
  nextPage,
}: CursorPaginationProps) {
  if (pageNumber === 1 && !hasNextPage) return null;

  return (
    <Flex asChild align="center" justify="end" gap="2" wrap="wrap">
      <nav aria-label={label}>
        <Text size="2" color="gray" aria-live="polite">
          Page {pageNumber}
        </Text>
        <Button
          variant="soft"
          color="gray"
          disabled={pageNumber === 1 || loading}
          onClick={previousPage}
        >
          <ChevronLeftIcon aria-hidden="true" />
          Previous
        </Button>
        <Button
          variant="soft"
          color="gray"
          disabled={!hasNextPage}
          onClick={nextPage}
        >
          Next
          <ChevronRightIcon aria-hidden="true" />
        </Button>
      </nav>
    </Flex>
  );
}
