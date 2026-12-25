import { contextBridge, ipcRenderer } from 'electron';
import type { NotificationWindowApi, NotificationPayload } from '../shared/types';

function listen<T>(channel: string, cb: (payload: T) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, payload: T): void => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const api: NotificationWindowApi = {
  onMessage: (cb) => listen<NotificationPayload>('notification:message', cb),
  reply: (payload) => ipcRenderer.invoke('notification:reply', payload),
  markRead: (payload) => ipcRenderer.invoke('notification:mark-read', payload),
  openChat: (payload) => ipcRenderer.invoke('notification:open-chat', payload),
  dismiss: () => ipcRenderer.invoke('notification:dismiss'),
  setPaused: (paused) => ipcRenderer.send('notification:set-paused', paused),
};

contextBridge.exposeInMainWorld('dtNotifications', api);
