import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './theme.css';
import './palettes.css';
import App from './App';
import { HostKeyDialog } from './components/HostKeyDialog';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    <HostKeyDialog />
  </StrictMode>,
);
