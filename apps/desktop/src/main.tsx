import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { holdDragCursors } from './lib/drag-cursor';
import { fontsReady } from './stores/ui';
import './index.css';

holdDragCursors();
void fontsReady.finally(() =>
    ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
        <React.StrictMode>
            <App />
        </React.StrictMode>,
    ),
);
