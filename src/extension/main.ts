import { createBrowserEnvironment } from './browser';
import { mountPopup } from './popup';

function start() {
  void mountPopup(document, createBrowserEnvironment());
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start, { once: true });
} else {
  start();
}
