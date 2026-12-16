declare module 'electron' {
  export interface Event {
    preventDefault(): void;
    readonly defaultPrevented?: boolean;
    readonly url?: string;
    readonly isMainFrame?: boolean;
  }

  export interface Rectangle {
    x: number;
    y: number;
    width: number;
    height: number;
  }

  export interface Display {
    readonly workArea: Rectangle;
  }

  export const screen: {
    getAllDisplays(): Display[];
  };

  export interface WebPreferences {
    preload?: string;
    nodeIntegration?: boolean;
    contextIsolation?: boolean;
    sandbox?: boolean;
    webSecurity?: boolean;
    allowRunningInsecureContent?: boolean;
    spellcheck?: boolean;
  }

  export interface BrowserWindowConstructorOptions {
    width?: number;
    height?: number;
    minWidth?: number;
    minHeight?: number;
    x?: number;
    y?: number;
    title?: string;
    backgroundColor?: string;
    show?: boolean;
    autoHideMenuBar?: boolean;
    webPreferences?: WebPreferences;
  }

  export interface HandlerDetails {
    url: string;
    frameName?: string;
    disposition?: string;
  }

  export type WindowOpenHandlerResponse =
    | { action: 'deny' }
    | { action: 'allow'; overrideBrowserWindowOptions?: BrowserWindowConstructorOptions };

  export interface PermissionRequestDetails {
    requestingUrl?: string;
    isMainFrame?: boolean;
  }

  export interface PermissionCheckDetails {
    requestingUrl?: string;
    isMainFrame?: boolean;
    securityOrigin?: string;
  }

  export interface Session {
    setPermissionRequestHandler(
      handler:
        | ((
            webContents: WebContents,
            permission: string,
            callback: (permissionGranted: boolean) => void,
            details: PermissionRequestDetails,
          ) => void)
        | null,
    ): void;
    setPermissionCheckHandler(
      handler:
        | ((
            webContents: WebContents | null,
            permission: string,
            requestingOrigin: string,
            details?: PermissionCheckDetails,
          ) => boolean)
        | null,
    ): void;
  }

  export interface NavigationDetails {
    url?: string;
    isMainFrame?: boolean;
    isSameDocument?: boolean;
  }

  export interface WebContents {
    readonly session: Session;
    setWindowOpenHandler(handler: (details: HandlerDetails) => WindowOpenHandlerResponse): void;
    on(
      event: 'will-navigate',
      listener: (event: Event, urlOrDetails?: string | NavigationDetails) => void,
    ): this;
    on(
      event: 'will-redirect',
      listener: (
        event: Event,
        urlOrDetails?: string | NavigationDetails,
        isInPlace?: boolean,
        isMainFrame?: boolean,
      ) => void,
    ): this;
    on(event: 'will-attach-webview', listener: (event: Event) => void): this;
    on(
      event: 'did-fail-load',
      listener: (
        event: Event,
        errorCode: number,
        errorDescription: string,
        validatedURL: string,
        isMainFrame: boolean,
      ) => void,
    ): this;
    reload(): void;
    reloadIgnoringCache(): void;
    openDevTools(options?: { mode?: 'right' | 'bottom' | 'undocked' | 'detach' }): void;
  }

  export class BrowserWindow {
    constructor(options?: BrowserWindowConstructorOptions);
    static getAllWindows(): BrowserWindow[];
    readonly webContents: WebContents;
    loadURL(url: string): Promise<void>;
    show(): void;
    focus(): void;
    isMinimized(): boolean;
    restore(): void;
    isMaximized(): boolean;
    maximize(): void;
    isDestroyed(): boolean;
    destroy(): void;
    getBounds(): Rectangle;
    reload(): void;
    on(
      event: 'close' | 'closed' | 'resize' | 'move' | 'maximize' | 'unmaximize',
      listener: () => void,
    ): this;
    once(event: 'ready-to-show', listener: () => void): this;
  }

  export interface MenuItemConstructorOptions {
    id?: string;
    label?: string;
    type?: 'normal' | 'separator' | 'submenu' | 'checkbox' | 'radio';
    role?:
      | 'undo'
      | 'redo'
      | 'cut'
      | 'copy'
      | 'paste'
      | 'selectAll'
      | 'reload'
      | 'forceReload'
      | 'toggleDevTools'
      | 'resetZoom'
      | 'zoomIn'
      | 'zoomOut'
      | 'togglefullscreen'
      | 'minimize'
      | 'zoom'
      | 'close'
      | 'about'
      | 'services'
      | 'hide'
      | 'hideOthers'
      | 'unhide'
      | 'quit';
    accelerator?: string;
    enabled?: boolean;
    checked?: boolean;
    submenu?: MenuItemConstructorOptions[];
    click?: () => void;
  }

  export class Menu {
    static buildFromTemplate(template: MenuItemConstructorOptions[]): Menu;
    static setApplicationMenu(menu: Menu | null): void;
  }

  export interface MessageBoxOptions {
    type?: 'none' | 'info' | 'error' | 'question' | 'warning';
    title?: string;
    message: string;
    detail?: string;
    buttons?: string[];
    defaultId?: number;
    cancelId?: number;
  }

  export interface MessageBoxReturnValue {
    response: number;
    checkboxChecked: boolean;
  }

  export interface App {
    readonly isPackaged: boolean;
    requestSingleInstanceLock(): boolean;
    whenReady(): Promise<void>;
    quit(): void;
    exit(exitCode?: number): void;
    getName(): string;
    getVersion(): string;
    getPath(name: 'userData' | 'home' | 'temp' | 'appData' | 'logs'): string;
    on(event: 'second-instance', listener: () => void): this;
    on(event: 'window-all-closed', listener: () => void): this;
    on(event: 'activate', listener: () => void): this;
    on(event: 'before-quit', listener: (event: Event) => void): this;
    on(
      event: 'web-contents-created',
      listener: (event: Event, contents: WebContents) => void,
    ): this;
  }

  export const app: App;

  export const shell: {
    openExternal(url: string): Promise<void>;
    openPath(path: string): Promise<string>;
  };

  export const clipboard: {
    writeText(text: string): void;
  };

  export const dialog: {
    showMessageBox(
      browserWindow: BrowserWindow,
      options: MessageBoxOptions,
    ): Promise<MessageBoxReturnValue>;
    showMessageBox(options: MessageBoxOptions): Promise<MessageBoxReturnValue>;
    showErrorBox(title: string, content: string): void;
  };

  export const contextBridge: {
    exposeInMainWorld(apiKey: string, api: unknown): void;
  };
}
