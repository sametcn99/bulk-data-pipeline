import '@radix-ui/themes/styles.css';
import './styles.css';
import { Theme } from '@radix-ui/themes';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { theme } from './theme';

const root = document.getElementById('root');
if (!root) throw new Error('React root element was not found.');

createRoot(root).render(
  <StrictMode>
    <Theme {...theme.root}>
      <App />
    </Theme>
  </StrictMode>,
);
