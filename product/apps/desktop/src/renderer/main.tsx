import { OfficeRoot, officeBridge } from './OfficeConnection.js';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import './tokens.css';
import './shell.css';
import './work.css';
import './archive.css';
import './marketing.css';
import './ads.css';
import './analytics.css';
import './settings.css';

// 브라우저 미리보기 빌드에서만 통로를 대신 놓는다. 설치본에는 실리지 않는다.
if (import.meta.env.VITE_CHIYU_PREVIEW) {
  const { installPreviewBridge } = await import('./previewBridge.js');
  installPreviewBridge();
}

const root=document.getElementById('root');
if(!root) throw new Error('ROOT_ELEMENT_MISSING');
createRoot(root).render(<StrictMode>{officeBridge ? <OfficeRoot><App/></OfficeRoot> : <App/>}</StrictMode>);
