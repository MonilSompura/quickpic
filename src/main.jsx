import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
import { startNativeAuthTokenSync } from './utils/firebaseService';
import './index.css';

// Keep the native widget bridge supplied with a current Firebase ID token, which
// the home screen widget's FCM push path needs in order to read a thumbnail under
// the membership-scoped security rules. Started once, outside React, so it is not
// affected by StrictMode's double-mounting or by component lifecycles. No-ops in a
// plain browser, where no native bridge exists.
startNativeAuthTokenSync();

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
