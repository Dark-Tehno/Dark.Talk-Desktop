import type { NotificationActionPayload, NotificationPayload } from '../shared/types';

const title = document.getElementById('chat-title') as HTMLElement;
const sender = document.getElementById('sender') as HTMLElement;
const preview = document.getElementById('preview') as HTMLElement;
const replyForm = document.getElementById('reply-form') as HTMLFormElement;
const replyText = document.getElementById('reply-text') as HTMLInputElement;
const replyButton = document.getElementById('reply') as HTMLButtonElement;
const markReadButton = document.getElementById('mark-read') as HTMLButtonElement;
const dismissButton = document.getElementById('dismiss') as HTMLButtonElement;
const openChatButton = document.getElementById('open-chat') as HTMLButtonElement;
const error = document.getElementById('error') as HTMLElement;

let notification: NotificationPayload | null = null;
let busy = false;
let closing = false;

function actionPayload(): NotificationActionPayload | null {
  return notification
    ? { id: notification.id, chatId: notification.chatId, messageId: notification.messageId }
    : null;
}

async function dismiss(): Promise<void> {
  if (closing) return;
  closing = true;
  await window.dtNotifications.dismiss();
}

async function openChat(): Promise<void> {
  const action = actionPayload();
  if (!action) return;
  const result = await window.dtNotifications.openChat(action);
  if (result.ok) await dismiss();
  else error.textContent = result.error ?? 'Unable to open chat';
}

async function markRead(): Promise<void> {
  const action = actionPayload();
  if (!action || busy) return;
  busy = true;
  markReadButton.disabled = true;
  error.textContent = '';
  try {
    const result = await window.dtNotifications.markRead(action);
    if (result.ok) await dismiss();
    else error.textContent = result.error ?? 'Unable to mark message as read';
  } finally {
    busy = false;
    markReadButton.disabled = false;
  }
}

async function reply(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  const action = actionPayload();
  const text = replyText.value.trim();
  if (!action || !text || busy) return;
  busy = true;
  replyButton.disabled = true;
  replyButton.textContent = notification?.labels.sending ?? '';
  error.textContent = '';
  window.dtNotifications.setPaused(true);
  let dismissed = false;
  try {
    const result = await window.dtNotifications.reply({ ...action, text });
    if (result.ok) {
      dismissed = true;
      await dismiss();
    }
    else error.textContent = result.error ?? 'Unable to send reply';
  } finally {
    busy = false;
    if (!dismissed && !closing) {
      replyButton.disabled = false;
      if (notification) replyButton.textContent = notification.labels.reply;
      window.dtNotifications.setPaused(false);
    }
  }
}

window.dtNotifications.onMessage((payload) => {
  notification = payload;
  title.textContent = payload.title;
  sender.textContent = payload.sender;
  preview.textContent = payload.preview;
  replyText.placeholder = payload.labels.placeholder;
  replyButton.textContent = payload.labels.reply;
  markReadButton.textContent = payload.labels.markRead;
  dismissButton.setAttribute('aria-label', payload.labels.close);
  openChatButton.setAttribute('aria-label', payload.title);
  document.documentElement.lang = payload.language;
});

replyForm.addEventListener('submit', (event) => void reply(event));
markReadButton.addEventListener('click', () => void markRead());
dismissButton.addEventListener('click', () => void dismiss());
openChatButton.addEventListener('click', () => void openChat());
document.getElementById('card')?.addEventListener('mouseenter', () => window.dtNotifications.setPaused(true));
document.getElementById('card')?.addEventListener('mouseleave', () => window.dtNotifications.setPaused(false));
