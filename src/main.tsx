import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from '@/app/App';
import { bootstrapSession } from '@/store/auth.store';
import './index.css';

// After a new version is deployed, a tab that was already open can ask for a page file that no longer exists.
// Reload once to pick up the new version (the flag stops it from ever looping).
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault()
  try {
    if (sessionStorage.getItem('karta:reloaded-for-update')) return
    sessionStorage.setItem('karta:reloaded-for-update', '1')
  } catch { /* private mode: reload anyway, once per event */ }
  window.location.reload()
})

void bootstrapSession();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
