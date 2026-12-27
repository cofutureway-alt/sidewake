import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Root } from './app';
import './styles/base.css';
import './styles/controls.css';
import './styles/shell.css';
import './styles/home.css';
import './styles/apps.css';
import './styles/import.css';
import './styles/devices.css';
import './styles/pages.css';
import './styles/motion.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
