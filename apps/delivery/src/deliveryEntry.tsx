import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import App from './App';
import PasswordSetup from './components/PasswordSetup';
import './responsive.css';

// Capture the invite/recovery route before the auth SDK consumes the URL fragment.
document.title = '納品アプリ';
const setup = new URLSearchParams(location.search).get('setup') === '1'
  || ['invite', 'recovery'].includes(new URLSearchParams(location.hash.slice(1)).get('type') ?? '');

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {setup ? <PasswordSetup /> : <App />}
  </React.StrictMode>,
);
import './inventoryLayout.css';

import './listingLayout.css';
import './pcInventoryLayout.css';
import './mobileApp.css';
