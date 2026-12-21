import React from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { BrowserRouter } from 'react-router';
import App from './App.jsx';
import ApplicationErrorBoundary from './components/common/ApplicationErrorBoundary.jsx';
import SessionBootstrap from './components/common/SessionBootstrap.jsx';
import { store } from './redux/store/store.js';
import './styles/global.css';

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <Provider store={store}>
      <ApplicationErrorBoundary>
        <BrowserRouter>
          <SessionBootstrap>
            <App />
          </SessionBootstrap>
        </BrowserRouter>
      </ApplicationErrorBoundary>
    </Provider>
  </React.StrictMode>,
);
