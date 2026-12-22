import '@fontsource-variable/plus-jakarta-sans';
import './styles/global.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { RouterProvider } from 'react-router/dom';
import { store } from './state/store.js';
import { router } from './routing/router.jsx';
import { envError } from './config/env.js';

createRoot(document.getElementById('root')).render(
  envError ? (
    <main
      style={{
        minHeight: '100vh',
        display: 'grid',
        placeContent: 'center',
        padding: 24,
        fontFamily: 'sans-serif',
      }}
    >
      <h1>Administrator configuration is invalid</h1>
      <p>{envError}</p>
    </main>
  ) : (
    <StrictMode>
      <Provider store={store}>
        <RouterProvider router={router} />
      </Provider>
    </StrictMode>
  ),
);
