import { app, BrowserWindow, desktopCapturer, dialog, ipcMain, Menu, nativeImage, powerMonitor, protocol, screen, session, shell, Tray } from 'electron';
import { autoUpdater } from 'electron-updater';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import { Readable } from 'node:stream';
import path from 'node:path';
import type { ApiRequest, Message, NotificationActionPayload, NotificationPayload, SessionInfo, SettingsPatch } from '../shared/types';
import { addAuthHeaders, apiRequest, resolveUrl, toPublic, userAgent } from './net';
import { DataCache, MediaCache } from './cache';
import { Store } from './store';
import { WsManager } from './ws';

// Must run before app is ready. dtmedia://m/?u=<url> lets <img>/<audio>/<video> load
// authenticated media: the main process adds the token and streams the bytes.
protocol.registerSchemesAsPrivileged([
  { scheme: 'dtmedia', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true } },
]);

let win: BrowserWindow | null = null;
let store: Store;
let ws: WsManager;
let cache: DataCache;
let media: MediaCache;
let pendingScreenId: string | null = null;
let refreshOnlineHeartbeat: (() => void) | null = null;
let tray: Tray | null = null;
let quitting = false;

interface ToastEntry {
  window: BrowserWindow;
  payload: NotificationPayload;
  timer: NodeJS.Timeout | null;
  paused: boolean;
}

const toastWindows = new Map<string, ToastEntry>();
const TOAST_WIDTH = 380;
const TOAST_HEIGHT = 210;
const TOAST_GAP = 10;
const TOAST_LIFETIME_MS = 9000;

function send(channel: string, payload?: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 900,
    minHeight: 560,
    backgroundColor: '#070B14',
    title: 'Dark.Talk',
    autoHideMenuBar: true,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  win.loadFile(path.join(__dirname, 'index.html'));

  // Links never navigate the app window – they open in the default browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) {
      e.preventDefault();
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    }
  });
  win.on('close', (event) => {
    if (store?.backgroundEnabled && !quitting) {
      event.preventDefault();
      win?.hide();
    }
  });
  win.on('closed', () => {
    win = null;
  });
}

function showMainWindow(): void {
  if (!win || win.isDestroyed()) {
    createWindow();
    return;
  }
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.show();
  win.focus();
}

function sendToMainWhenReady(channel: string, payload: unknown): void {
  const target = win;
  if (!target || target.isDestroyed()) return;
  const deliver = (): void => {
    if (!target.isDestroyed()) target.webContents.send(channel, payload);
  };
  if (target.webContents.isLoading()) target.webContents.once('did-finish-load', deliver);
  else deliver();
}

function setAutoLaunch(enabled: boolean): void {
  if (process.platform !== 'win32') throw new Error('Background startup is supported on Windows only');
  const executablePath = process.env.PORTABLE_EXECUTABLE_FILE || app.getPath('exe');
  const args = ['--background'];
  app.setLoginItemSettings({ openAtLogin: enabled, path: executablePath, args });
  if (app.getLoginItemSettings({ path: executablePath, args }).openAtLogin !== enabled) {
    throw new Error('Windows did not apply the startup setting');
  }
}

function disableBackgroundMode(): void {
  try {
    setAutoLaunch(false);
    store.setBackgroundEnabled(false);
    tray?.destroy();
    tray = null;
    showMainWindow();
  } catch (error) {
    console.error('Unable to disable background mode:', error);
    dialog.showErrorBox('Dark.Talk', (error as Error).message);
  }
}

function createTray(): void {
  if (tray || process.platform !== 'win32' || !store?.backgroundEnabled) return;
  const iconPath = path.join(__dirname, 'tray.ico');
  const icon = nativeImage.createFromPath(iconPath);
  if (icon.isEmpty()) {
    console.error(`Unable to load tray icon: ${iconPath}`);
    return;
  }
  tray = new Tray(icon);
  tray.setToolTip('Dark.Talk');
  const english = /^en/i.test(store.userLanguage);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: english ? 'Open Dark.Talk' : 'Открыть Dark.Talk', click: showMainWindow },
    { label: english ? 'Disable background mode' : 'Отключить фоновый режим', click: disableBackgroundMode },
    { type: 'separator' },
    { label: english ? 'Exit' : 'Выйти', click: () => app.quit() },
  ]));
  tray.on('click', showMainWindow);
}

function relayoutToastWindows(): void {
  const area = screen.getPrimaryDisplay().workArea;
  const entries = [...toastWindows.values()].reverse();
  entries.forEach((entry, index) => {
    if (entry.window.isDestroyed()) return;
    const x = area.x + area.width - TOAST_WIDTH - 16;
    const y = area.y + area.height - TOAST_HEIGHT - 16 - index * (TOAST_HEIGHT + TOAST_GAP);
    entry.window.setPosition(x, Math.max(area.y + 8, y), false);
  });
}

function scheduleToastClose(entry: ToastEntry): void {
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = null;
  if (!entry.paused) entry.timer = setTimeout(() => entry.window.close(), TOAST_LIFETIME_MS);
}

function closeToastWindows(): void {
  for (const entry of toastWindows.values()) entry.window.close();
}

function showMessageNotification(message: Message): void {
  if (message.is_deleted || message.message_type === 'system' || message.sender?.id === store.userId) return;
  if (win && !win.isDestroyed() && win.isVisible() && win.isFocused()) return;

  const chat = cache.getChats().find((item) => item.id === message.chat_id);
  const english = /^en/i.test(store.userLanguage);
  const other = chat?.participants?.find((participant) => participant.user?.id !== store.userId)?.user;
  const title = chat?.chat_type === 'bot'
    ? chat.bot?.name || chat.title
    : chat?.chat_type === 'group'
      ? chat.title
      : other?.username || chat?.title;
  const sender = message.sender_bot?.name || message.sender?.username || (english ? 'New message' : 'Новое сообщение');
  const preview = message.text?.trim()
    || (message.message_type === 'image' ? (english ? 'Photo' : 'Фото')
      : message.message_type === 'voice_message' ? (english ? 'Voice message' : 'Голосовое сообщение')
        : message.attachment_name || (english ? 'File' : 'Файл'));
  const payload: NotificationPayload = {
    id: `${message.chat_id}:${message.id}`,
    chatId: message.chat_id,
    messageId: message.id,
    language: english ? 'en' : 'ru',
    title: title || (english ? `Chat #${message.chat_id}` : `Чат #${message.chat_id}`),
    sender,
    preview,
    labels: english
      ? { reply: 'Reply', markRead: 'Mark as read', placeholder: 'Write a reply…', close: 'Close', sending: 'Sending…' }
      : { reply: 'Ответить', markRead: 'Прочитано', placeholder: 'Написать ответ…', close: 'Закрыть', sending: 'Отправка…' },
  };

  if (toastWindows.size >= 3) {
    const oldest = toastWindows.values().next().value as ToastEntry | undefined;
    if (oldest) {
      if (oldest.timer) clearTimeout(oldest.timer);
      toastWindows.delete(oldest.payload.id);
      oldest.window.close();
    }
  }

  const notificationWindow = new BrowserWindow({
    width: TOAST_WIDTH,
    height: TOAST_HEIGHT,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    show: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: '#101827',
    webPreferences: {
      preload: path.join(__dirname, 'notification-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  const entry: ToastEntry = { window: notificationWindow, payload, timer: null, paused: false };
  toastWindows.set(payload.id, entry);
  notificationWindow.setAlwaysOnTop(true);
  notificationWindow.once('closed', () => {
    if (entry.timer) clearTimeout(entry.timer);
    toastWindows.delete(payload.id);
    relayoutToastWindows();
  });
  notificationWindow.webContents.once('did-finish-load', () => {
    notificationWindow.webContents.send('notification:message', payload);
    notificationWindow.showInactive();
    scheduleToastClose(entry);
    relayoutToastWindows();
  });
  void notificationWindow.loadFile(path.join(__dirname, 'notification.html')).catch((error: unknown) => {
    console.error('Unable to load message notification:', error);
    notificationWindow.close();
  });
}

function isToastSender(sender: Electron.WebContents, payload: NotificationActionPayload): ToastEntry | null {
  const entry = toastWindows.get(payload.id);
  return entry && entry.window.webContents.id === sender.id
    && entry.payload.chatId === payload.chatId
    && entry.payload.messageId === payload.messageId
    ? entry
    : null;
}

function showUpdateMessage(options: Electron.MessageBoxOptions): Promise<Electron.MessageBoxReturnValue> {
  if (win && !win.isDestroyed()) return dialog.showMessageBox(win, options);
  return dialog.showMessageBox(options);
}

function setupAutoUpdates(): void {
  if (!app.isPackaged || process.env.PORTABLE_EXECUTABLE_DIR) return;

  const isRussian = app.getLocale().toLowerCase().startsWith('ru');
  let downloadStarted = false;

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-available', (info) => {
    downloadStarted = true;
    console.info(`Downloading Dark.Talk update ${info.version}`);
  });
  autoUpdater.on('update-not-available', () => {
    downloadStarted = false;
  });
  autoUpdater.on('update-downloaded', (info) => {
    downloadStarted = false;
    void showUpdateMessage({
      type: 'info',
      title: isRussian ? 'Обновление Dark.Talk' : 'Dark.Talk update',
      message: isRussian ? `Версия ${info.version} загружена` : `Version ${info.version} is ready`,
      detail: isRussian
        ? 'Перезапустите приложение, чтобы установить обновление. Можно сделать это позже — обновление установится при следующем выходе.'
        : 'Restart the app to install the update. You can do this later; it will be installed when you next quit.',
      buttons: [isRussian ? 'Перезапустить сейчас' : 'Restart now', isRussian ? 'Позже' : 'Later'],
      defaultId: 0,
      cancelId: 1,
    })
      .then(({ response }) => {
        if (response === 0) autoUpdater.quitAndInstall();
      })
      .catch((error: unknown) => console.error('Unable to show update prompt:', error));
  });
  autoUpdater.on('error', (error) => {
    console.error('Dark.Talk auto-update error:', error);
    if (!downloadStarted) return;
    downloadStarted = false;
    void showUpdateMessage({
      type: 'error',
      title: isRussian ? 'Ошибка обновления' : 'Update error',
      message: isRussian ? 'Не удалось загрузить обновление.' : 'The update could not be downloaded.',
      detail: isRussian
        ? 'Проверьте подключение к интернету. Приложение попробует снова при следующем запуске.'
        : 'Check your internet connection. The app will try again the next time it starts.',
    })
      .catch((dialogError: unknown) => console.error('Unable to show update error:', dialogError));
  });

  void autoUpdater.checkForUpdates().catch((error: unknown) => {
    console.error('Dark.Talk update check failed:', error);
  });
}

function parseRange(header: string | null, size: number): { start: number; end: number } | null {
  const m = header && /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (!m[1] && !m[2])) return null;
  let start = m[1] ? Number(m[1]) : size - Number(m[2]);
  let end = m[1] && m[2] ? Number(m[2]) : size - 1;
  start = Math.max(0, start);
  end = Math.min(size - 1, end);
  return start <= end ? { start, end } : null;
}

function serveCached(file: string, size: number, type: string, rangeHeader: string | null): Response {
  const range = parseRange(rangeHeader, size);
  const headers = new Headers({ 'content-type': type, 'accept-ranges': 'bytes' });
  if (!range) {
    headers.set('content-length', String(size));
    return new Response(Readable.toWeb(createReadStream(file)) as unknown as ReadableStream, { status: 200, headers });
  }
  headers.set('content-range', `bytes ${range.start}-${range.end}/${size}`);
  headers.set('content-length', String(range.end - range.start + 1));
  return new Response(Readable.toWeb(createReadStream(file, { start: range.start, end: range.end })) as unknown as ReadableStream, { status: 206, headers });
}

function registerMediaProtocol(): void {
  protocol.handle('dtmedia', async (req) => {
    // dtmedia://k/?key=<sha1> serves an already cached file by key (used by the cache manager preview).
    const cacheKey = new URL(req.url).searchParams.get('key');
    if (cacheKey) {
      if (!/^[0-9a-f]{40}$/.test(cacheKey)) return new Response('Bad key', { status: 400 });
      const cached = await media.lookup(cacheKey);
      return cached ? serveCached(cached.file, cached.size, cached.type, req.headers.get('range')) : new Response('Not found', { status: 404 });
    }
    const raw = new URL(req.url).searchParams.get('u');
    const target = raw ? resolveUrl(store, raw) : null;
    if (!target || !/^https?:\/\//i.test(target)) return new Response('Bad media url', { status: 400 });

    const range = req.headers.get('range');
    const key = media.key(target);

    // Offline-first: anything downloaded once is served from disk (also with the server unreachable).
    const hit = await media.lookup(key);
    if (hit) return serveCached(hit.file, hit.size, hit.type, range);

    const headers = new Headers({ 'User-Agent': userAgent() });
    addAuthHeaders(store, headers, target);
    try {
      const upstream = await fetch(target, { headers });
      const type = upstream.headers.get('content-type') ?? 'application/octet-stream';
      const length = Number(upstream.headers.get('content-length') ?? 0);
      if (!upstream.ok || !upstream.body || length > media.maxFile) {
        const out = new Headers();
        for (const h of ['content-type', 'content-length', 'cache-control']) {
          const v = upstream.headers.get(h);
          if (v) out.set(h, v);
        }
        return new Response(upstream.body, { status: upstream.status, headers: out });
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      await media.store(key, buf, type, target);
      const stored = await media.lookup(key);
      if (stored) return serveCached(stored.file, stored.size, stored.type, range);
      return new Response(buf, { status: 200, headers: { 'content-type': type } });
    } catch {
      return new Response('Offline', { status: 502 });
    }
  });
}

function registerIpc(): void {
  let onlineTimer: ReturnType<typeof setTimeout> | null = null;
  let onlineRequestPending = false;
  const stopOnlineHeartbeat = (): void => {
    if (onlineTimer) clearTimeout(onlineTimer);
    onlineTimer = null;
  };
  const wipeLocalData = (): void => {
    cache.clear();
    void media.clear();
  };
  const handleUnauthorized = (): void => {
    stopOnlineHeartbeat();
    wipeLocalData();
    closeToastWindows();
    store.clearAuth();
    ws.disconnectAll();
    send('auth:cleared');
  };
  const scheduleOnlineHeartbeat = (): void => {
    stopOnlineHeartbeat();
    if (!store.token) return;
    onlineTimer = setTimeout(() => void updateOnlineHeartbeat(), 3 * 60 * 1000);
  };
  const updateOnlineHeartbeat = async (): Promise<void> => {
    if (!store.token || onlineRequestPending) return;
    onlineRequestPending = true;
    try {
      const result = await apiRequest(store, { method: 'POST', path: 'account/api/set-online/' }, handleUnauthorized);
      if (!result.ok) console.warn('Unable to update online status:', result.networkError ?? `HTTP ${result.status}`);
    } finally {
      onlineRequestPending = false;
      scheduleOnlineHeartbeat();
    }
  };
  const startOnlineHeartbeat = (): void => {
    stopOnlineHeartbeat();
    if (store.token) void updateOnlineHeartbeat();
  };
  refreshOnlineHeartbeat = startOnlineHeartbeat;

  ipcMain.handle('settings:get', () => toPublic(store));

  ipcMain.handle('settings:set', (_e, patch: SettingsPatch) => {
    const before = `${store.serverDomain}|${store.useSsl}`;
    const limitBefore = store.mediaCacheLimitMb;
    const domainBefore = store.serverDomain;
    store.patch(patch);
    if (limitBefore !== store.mediaCacheLimitMb) void media.evict();
    if (domainBefore !== store.serverDomain) {
      // another server = other accounts and chats: never mix their data
      closeToastWindows();
      cache.clear();
      void media.clear();
    }
    const after = `${store.serverDomain}|${store.useSsl}`;
    if (before !== after && store.token) {
      ws.disconnectAll();
      ws.connectChats();
      startOnlineHeartbeat();
    }
    return toPublic(store);
  });

  ipcMain.handle('auth:setSession', (_e, s: SessionInfo) => {
    closeToastWindows();
    store.setSession(s);
    ws.connectChats();
    startOnlineHeartbeat();
    return toPublic(store);
  });

  ipcMain.handle('auth:clear', () => {
    stopOnlineHeartbeat();
    wipeLocalData();
    closeToastWindows();
    ws.disconnectAll();
    store.clearAuth();
    return toPublic(store);
  });

  ipcMain.handle('api:request', (_e, req: ApiRequest) => apiRequest(store, req, handleUnauthorized));

  ipcMain.handle('background:enable', () => {
    try {
      setAutoLaunch(true);
      store.setBackgroundEnabled(true);
      createTray();
      return { ok: true };
    } catch (error) {
      console.error('Unable to enable background mode:', error);
      try {
        setAutoLaunch(false);
      } catch (resetError) {
        console.error('Unable to roll back background startup:', resetError);
      }
      store.setBackgroundEnabled(false);
      tray?.destroy();
      tray = null;
      return { ok: false, error: (error as Error).message };
    }
  });

  ipcMain.handle('notification:reply', async (event, value: unknown) => {
    const payload = value as (NotificationActionPayload & { text?: unknown }) | null;
    if (!payload || !isToastSender(event.sender, payload)) return { ok: false, error: 'Invalid notification action' };
    const text = typeof payload.text === 'string' ? payload.text.trim() : '';
    if (!text || text.length > 4096) return { ok: false, error: 'Message must contain 1–4096 characters' };
    const result = await apiRequest(
      store,
      {
        method: 'POST',
        path: 'chat/api/messages/create/',
        json: { chat_id: payload.chatId, text, message_type: 'text', reply_to: payload.messageId },
      },
      handleUnauthorized,
    );
    return result.ok
      ? { ok: true }
      : { ok: false, error: result.networkError ?? `HTTP ${result.status}` };
  });

  ipcMain.handle('notification:mark-read', async (event, value: unknown) => {
    const payload = value as NotificationActionPayload | null;
    if (!payload || !isToastSender(event.sender, payload)) return { ok: false, error: 'Invalid notification action' };
    const result = await apiRequest(
      store,
      { method: 'POST', path: `chat/api/messages/read/${payload.messageId}/` },
      handleUnauthorized,
    );
    return result.ok
      ? { ok: true }
      : { ok: false, error: result.networkError ?? `HTTP ${result.status}` };
  });

  ipcMain.handle('notification:open-chat', (event, value: unknown) => {
    const payload = value as NotificationActionPayload | null;
    if (!payload || !isToastSender(event.sender, payload)) return { ok: false, error: 'Invalid notification action' };
    showMainWindow();
    sendToMainWhenReady('notification:open-chat', payload.chatId);
    return { ok: true };
  });

  ipcMain.handle('notification:dismiss', (event) => {
    const entry = [...toastWindows.values()].find((item) => item.window.webContents.id === event.sender.id);
    entry?.window.close();
  });

  ipcMain.on('notification:set-paused', (event, paused: unknown) => {
    const entry = [...toastWindows.values()].find((item) => item.window.webContents.id === event.sender.id);
    if (!entry) return;
    entry.paused = paused === true;
    scheduleToastClose(entry);
  });

  ipcMain.handle('ws:connectChats', () => ws.connectChats());
  ipcMain.handle('ws:enterRoom', (_e, chatId: number) => ws.enterRoom(chatId));
  ipcMain.handle('ws:leaveRoom', () => ws.leaveRoom());
  ipcMain.handle('ws:disconnect', () => ws.disconnectAll());
  ipcMain.handle('ws:reconnect', () => ws.reconnectAll());
  ipcMain.handle('ws:send', (_e, payload: unknown) => ws.send(payload));
  ipcMain.handle('ws:sendCall', (_e, payload: unknown) => ws.send(payload, 'chats'));

  // Screen sharing: the renderer shows its own picker, then getDisplayMedia() is answered with the chosen source.
  ipcMain.handle('screen:sources', async () => {
    const list = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 200 }, fetchWindowIcons: false });
    return list.map((s) => ({ id: s.id, name: s.name, thumbnail: s.thumbnail.toDataURL(), isScreen: s.id.startsWith('screen:') }));
  });
  ipcMain.handle('screen:select', (_e, id: string | null) => {
    pendingScreenId = id;
  });

  ipcMain.handle('file:save', async (_e, url: string, name: string) => {
    try {
      const target = resolveUrl(store, url);
      if (!target || !/^https?:\/\//i.test(target)) return { ok: false, error: 'Bad url' };
      const safeName = path.basename(name || 'file').replace(/[<>:"/\\|?*]/g, '_') || 'file';
      const pick = await dialog.showSaveDialog(win ?? undefined!, { defaultPath: safeName });
      if (pick.canceled || !pick.filePath) return { ok: false, error: 'cancelled' };
      const headers = new Headers({ 'User-Agent': userAgent() });
      addAuthHeaders(store, headers, target);
      const res = await fetch(target, { headers });
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
      await fs.writeFile(pick.filePath, Buffer.from(await res.arrayBuffer()));
      return { ok: true, path: pick.filePath };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });

  // ---- offline storage (renderer reads it first, then refreshes from the server)
  ipcMain.handle('cache:me', () => cache.getMe());
  ipcMain.handle('cache:setMe', (_e, u) => cache.setMe(u));
  ipcMain.handle('cache:chats', () => cache.getChats());
  ipcMain.handle('cache:saveChats', (_e, chats) => cache.setChats(chats));
  ipcMain.handle('cache:messages', (_e, chatId: number) => cache.getMessages(chatId));
  ipcMain.handle('cache:saveMessages', (_e, chatId: number, list) => cache.setMessages(chatId, list));
  ipcMain.handle('cache:removeChat', (_e, chatId: number) => cache.removeChat(chatId));
  ipcMain.handle('cache:sizes', async () => ({ data: cache.sizeBytes(), media: await media.size() }));
  ipcMain.handle('cache:clearData', () => cache.clear());
  ipcMain.handle('cache:clearMedia', async () => {
    await media.clear();
    await session.defaultSession.clearCache();
  });
  ipcMain.handle('cache:listMedia', async () => await media.list());
  ipcMain.handle('cache:deleteMedia', async (_e, keys: string[]) => await media.delete(keys));

  ipcMain.handle('app:openExternal', async (_e, url: string) => {
    if (/^https?:\/\//i.test(url)) await shell.openExternal(url);
  });

  if (store.token) startOnlineHeartbeat();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine) => {
    if (commandLine.includes('--background')) return;
    void app.whenReady().then(showMainWindow);
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    app.setAppUserModelId('com.darktehno.darktalk.desktop');

    store = new Store();
    cache = new DataCache(() => store.userId);
    media = new MediaCache(() => store.mediaCacheLimitMb * 1024 * 1024);
    ws = new WsManager(store, send, (ev) => {
      cache.applyEvent(ev);
      if (ev.type === 'message_created' && ev.message) showMessageNotification(ev.message as Message);
    });

    // Microphone / camera (calls, voice messages), screen capture and notifications – only for our own UI.
    const allowed = new Set(['media', 'display-capture', 'notifications']);
    session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(allowed.has(permission)));
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));

    session.defaultSession.setDisplayMediaRequestHandler(
      async (_req, callback) => {
        const id = pendingScreenId;
        pendingScreenId = null;
        try {
          const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
          const src = sources.find((s) => s.id === id);
          if (!src) return callback({});
          callback({ video: src });
        } catch {
          callback({});
        }
      },
      { useSystemPicker: false },
    );

    powerMonitor.on('resume', () => setTimeout(() => {
      ws.reconnectAll();
      refreshOnlineHeartbeat?.();
    }, 2000));

    registerMediaProtocol();
    registerIpc();
    createTray();
    const backgroundLaunch = process.argv.includes('--background') && store.backgroundEnabled && !!store.token;
    if (!backgroundLaunch) createWindow();
    setupAutoUpdates();
    if (store.token) ws.connectChats();

    app.on('activate', () => {
      showMainWindow();
    });
  });

  app.on('before-quit', () => {
    quitting = true;
    cache?.flushSync();
    ws?.disconnectAll();
    closeToastWindows();
    tray?.destroy();
    tray = null;
  });

  app.on('window-all-closed', () => {
    if (store?.backgroundEnabled) return;
    ws?.disconnectAll();
    if (process.platform !== 'darwin') app.quit();
  });
}
