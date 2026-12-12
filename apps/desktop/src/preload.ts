/**
 * Sandboxed Electron preload script (compiled to dist/preload.cjs).
 *
 * Exposes ONLY a frozen, read-only desktop runtime badge on `window.pharosDesktop`.
 * Intentionally omits `ipcRenderer`, Node built-ins, and any privileged bridge methods.
 */
(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const electron = require('electron') as typeof import('electron');

  const versions = Object.freeze({
    electron: typeof process?.versions?.electron === 'string' ? process.versions.electron : null,
    node: typeof process?.versions?.node === 'string' ? process.versions.node : null,
    chrome: typeof process?.versions?.chrome === 'string' ? process.versions.chrome : null,
  });

  const desktopInfo = Object.freeze({
    isDesktop: true as const,
    platform: typeof process?.platform === 'string' ? process.platform : 'unknown',
    versions,
  });

  electron.contextBridge.exposeInMainWorld('pharosDesktop', desktopInfo);
})();
