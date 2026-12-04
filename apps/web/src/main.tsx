import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './i18n';
import './index.css';
import { initThemeEngine, ToastProvider } from './design-system';
import { AuthProvider } from './stores/authStore';
import { MusicPlayerProvider } from './stores/musicPlayerStore';
import { App } from './App';

initThemeEngine();

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root element #root not found');
}

createRoot(rootEl).render(
  <StrictMode>
    <ToastProvider>
      <AuthProvider>
        <MusicPlayerProvider>
          <App />
        </MusicPlayerProvider>
      </AuthProvider>
    </ToastProvider>
  </StrictMode>,
);
