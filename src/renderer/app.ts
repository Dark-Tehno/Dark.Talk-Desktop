import * as api from './api';
import { buildAuthView } from './auth';
import { buildSidebar, type Sidebar } from './chats';
import { call, mountCallUi } from './call';
import { RoomView } from './room';
import { applyThemeVars, openSettings } from './settings';
import { S, nav } from './state';
import { btn, h, icon, toast } from './ui';
import { chatTitle, setLanguage, t } from './util';

const root = document.getElementById('app') as HTMLElement;

let sidebar: Sidebar | null = null;
let room: RoomView | null = null;
let main: HTMLElement | null = null;
let openChatId: number | null = null;
let backgroundPrompt: HTMLElement | null = null;
let backgroundPromptDismissed = false;
let pendingNotificationChatId: number | null = null;
let shellReady = false;
let unsubs: (() => void)[] = [];
let unmountCall: (() => void) | null = null;

function placeholder(): HTMLElement {
  return h('div', { class: 'placeholder' }, h('div', { class: 'big-icon' }, icon('send', 36)), h('div', null, t('selectChat')));
}

function teardownShell(): void {
  shellReady = false;
  for (const u of unsubs) u();
  unsubs = [];
  sidebar?.stop();
  sidebar = null;
  room?.destroy();
  room = null;
  openChatId = null;
  document.title = 'Dark.Talk';
  unmountCall?.();
  unmountCall = null;
  if (call.busy) call.hangUp();
  void window.dt.ws.disconnect();
}

function showAuth(): void {
  teardownShell();
  S.botTestingAllowed = false;
  root.replaceChildren(buildAuthView(() => void showShell()));
}

/** Pulls the latest data over HTTP (events may have been missed while a socket was down or the window slept). */
function catchUp(): void {
  void sidebar?.reload();
  void room?.refreshLatest();
}

async function showShell(): Promise<void> {
  teardownShell();
  S.botTestingAllowed = false;
  if (!S.me) {
    const p = await api.getProfile();
    if (p.ok) {
      S.me = (p.data as any).user ?? p.data;
      void window.dt.cache.setMe(S.me);
    } else if (p.status === 401 || p.status === 403) return showAuth();
    else S.me = await window.dt.cache.me(); // server unreachable: work from the saved profile
  }
  if (S.me?.language) setLanguage(S.me.language);

  await api.refreshBotAccess();
  sidebar = buildSidebar((n) => {
    document.title = n > 0 ? `(${n}) Dark.Talk` : 'Dark.Talk';
  });
  backgroundPrompt = !S.settings.backgroundEnabled && !backgroundPromptDismissed ? makeBackgroundPrompt() : null;
  main = h('div', { class: 'main' }, backgroundPrompt, placeholder());
  root.replaceChildren(h('div', { class: 'shell' }, sidebar.el, main));

  unsubs.push(
    window.dt.onWsEvent((e) => {
      if (e.type.startsWith('call_')) {
        call.handleEvent(e);
        // The call record is posted to the chat as a message: make sure the open chat / list are up to date afterwards.
        if (e.type === 'call_ended') window.setTimeout(catchUp, 1200);
        return;
      }
      // one failing view must never starve the other
      try {
        sidebar?.handleEvent(e, openChatId);
      } catch (err) {
        console.error('sidebar event', err);
      }
      try {
        room?.handleEvent(e);
      } catch (err) {
        console.error('room event', err);
      }
    }),
    window.dt.onWsState((scope, state) => {
      if (scope === 'chats') {
        sidebar?.setConnState(state);
        call.onSocketState(state);
        if (state === 'connected') window.setTimeout(catchUp, 300);
      }
      else room?.setWsState(state);
    }),
  );

  unmountCall = mountCallUi();
  const onFocus = (): void => catchUp();
  const onOnline = (): void => void window.dt.ws.reconnect();
  window.addEventListener('focus', onFocus);
  window.addEventListener('online', onOnline);
  unsubs.push(() => (window.removeEventListener('focus', onFocus), window.removeEventListener('online', onOnline)));
  await window.dt.ws.connectChats();
  await sidebar.reload();
  shellReady = true;
  await openPendingNotificationChat();
}

function makeBackgroundPrompt(): HTMLElement {
  const message = h('div', { class: 'grow' },
    h('div', { class: 'strong' }, t('backgroundPromptTitle')),
    h('div', { class: 'small muted' }, t('backgroundPromptText')),
  );
  const error = h('div', { class: 'small background-prompt-error', style: { color: 'var(--error)' } });
  const prompt = h('div', { class: 'background-prompt' },
    message,
    btn(t('enableBackground'), async () => {
      const result = await window.dt.background.enable();
      if (!result.ok) {
        error.textContent = result.error ?? t('backgroundEnableFailed');
        return;
      }
      S.settings = await window.dt.settings.get();
      backgroundPromptDismissed = true;
      prompt.remove();
      backgroundPrompt = null;
    }),
    h('button', {
      class: 'icon-btn',
      type: 'button',
      title: t('close'),
      onclick: () => {
        backgroundPromptDismissed = true;
        prompt.remove();
        backgroundPrompt = null;
      },
    }, icon('close', 18)),
    error,
  );
  return prompt;
}

async function openPendingNotificationChat(): Promise<void> {
  if (!shellReady || pendingNotificationChatId === null) return;
  const chatId = pendingNotificationChatId;
  pendingNotificationChatId = null;
  const chats = await window.dt.cache.chats();
  const chat = chats.find((item) => item.id === chatId);
  const title = chat
    ? chatTitle(chat, S.settings.userId)
    : /^en/i.test(S.settings.userLanguage) ? `Chat #${chatId}` : `Чат #${chatId}`;
  openChat(chatId, title);
}

window.dt.notifications.onOpenChat((chatId) => {
  pendingNotificationChatId = chatId;
  void openPendingNotificationChat();
});

function openChat(chatId: number, title: string): void {
  if (!main || !sidebar) return;
  backgroundPromptDismissed = true;
  backgroundPrompt?.remove();
  backgroundPrompt = null;
  if (room && openChatId === chatId) {
    room.focusInput();
    return;
  }
  room?.destroy();
  openChatId = chatId;
  room = new RoomView(chatId, title);
  main.replaceChildren(room.el);
  sidebar.setActive(chatId);
  void window.dt.ws.enterRoom(chatId);
}

function closeRoom(): void {
  if (!main) return;
  room?.destroy();
  room = null;
  openChatId = null;
  main.replaceChildren(placeholder());
  sidebar?.setActive(null);
  void window.dt.ws.leaveRoom();
}

nav.openChat = openChat;
nav.closeRoom = closeRoom;
nav.reloadChats = () => void sidebar?.reload();
nav.openSettings = (tab) => openSettings(tab ?? 0);
nav.applyTheme = applyThemeVars;
nav.rebuild = () => {
  // Language / server / profile changed: rebuild the whole UI from fresh settings.
  void window.dt.settings.get().then(async (s) => {
    S.settings = s;
    setLanguage(s.userLanguage);
    if (s.isLoggedIn) await showShell();
    else showAuth();
  });
};
nav.signedOut = () => showAuth();
nav.botAccessChanged = () => {
  sidebar?.setBotAccess(S.botTestingAllowed);
  if (!S.botTestingAllowed && room?.chatType === 'bot') void room.removeUnavailableChat();
};
nav.chatUnavailable = async (chatId) => {
  await sidebar?.removeUnavailable(chatId);
};
nav.chatAvailable = (chatId) => sidebar?.allowChat(chatId);

async function boot(): Promise<void> {
  S.settings = await window.dt.settings.get();
  setLanguage(S.settings.userLanguage);
  applyThemeVars(S.settings.appTheme);
  window.dt.onAuthCleared(() => {
    S.me = null;
    S.botTestingAllowed = false;
    void window.dt.settings.get().then((s) => {
      S.settings = s;
      showAuth();
      toast(t('noConnection'), 'error');
    });
  });
  if (S.settings.isLoggedIn) await showShell();
  else showAuth();
}

void boot();
