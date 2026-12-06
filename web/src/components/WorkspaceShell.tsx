import { ReaderIcon } from '@radix-ui/react-icons';
import { Box, Container, Flex, Section, TabNav, Text } from '@radix-ui/themes';
import type { ReactNode } from 'react';
import { Link as RouterLink, useMatch } from 'react-router';

export function WorkspaceShell({ children }: { children: ReactNode }) {
  const isImportsPage = useMatch('/') !== null;

  return (
    <>
      <Box className="workspace-header" asChild>
        <header>
          <Container size="3" px={{ initial: '4', sm: '6' }}>
            <Flex
              direction={{ initial: 'column', xs: 'row' }}
              justify="between"
              align={{ initial: 'start', xs: 'center' }}
              gap="2"
              minHeight={{ xs: 'var(--space-9)' }}
              pt={{ initial: '3', xs: '0' }}
            >
              <Flex align="center" gap="3">
                <Flex
                  width="var(--space-7)"
                  height="var(--space-7)"
                  align="center"
                  justify="center"
                  className="workspace-emblem"
                  aria-hidden="true"
                >
                  <ReaderIcon />
                </Flex>
                <Text weight="bold" size="3">
                  Bulk Data Pipeline
                </Text>
              </Flex>
              <TabNav.Root aria-label="Main navigation" size="2">
                <TabNav.Link asChild active={isImportsPage}>
                  <RouterLink to="/">Imports</RouterLink>
                </TabNav.Link>
                <TabNav.Link href="/api/docs">API docs</TabNav.Link>
              </TabNav.Root>
            </Flex>
          </Container>
        </header>
      </Box>

      <Section asChild size={{ initial: '2', sm: '3' }}>
        <main>
          <Container size="3" px={{ initial: '4', sm: '6' }}>
            {children}
          </Container>
        </main>
      </Section>
    </>
  );
}
