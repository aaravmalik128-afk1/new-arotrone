// WhatsApp through WhatsApp Web in the hub's own Chromium session.
// The free route: no API key, no paid Business account. It needs the hub's browser logged into
// WhatsApp Web once (scan the QR in the live view); after that the session is kept.
import { sess, withChrome } from './browser.js';

export const onlyDigits = (p) => String(p || '').replace(/[^\d]/g, '');

// What the page is showing: the message box (logged in), a QR code (not logged in), or neither yet.
export async function pageState(page) {
  for (let i = 0; i < 24; i++) {
    const st = await withChrome(() => page.evaluate(() => {
      const box = document.querySelector('footer [contenteditable="true"], div[contenteditable="true"][data-tab="10"], div[contenteditable="true"][data-tab="6"]');
      const qr = document.querySelector('canvas');
      const txt = String(document.body?.innerText || '').slice(0, 400);
      if (box) return 'composer';
      if (qr || /scan|QR code|link a device/i.test(txt)) return 'qr';
      return '';
    })).catch(() => '');
    if (st) return st;
    await new Promise((r) => setTimeout(r, 800));
  }
  return 'unknown';
}

const SEND_SELECTORS = [
  'button[data-testid="send"]',
  'span[data-icon="send"]',
  'button[aria-label="Send"]',
  'button[aria-label*="Send"]',
  'div[role="button"][aria-label*="Send"]',
];

export async function whatsappSend(sid = 'chat', args = {}) {
  const phone = onlyDigits(args.to || args.phone);
  if (phone.length < 8 || phone.length > 15) return 'error: give the number with its country code, digits only (8 to 15 digits)';
  const text = String(args.text || '').trim();
  if (!text) return 'error: the message text is empty';
  if (text.length > 4000) return 'error: that is longer than WhatsApp takes in one message (' + text.length + ' characters)';
  try {
    const S = await sess(sid, 'chromium');
    const page = S.page;
    const url = 'https://web.whatsapp.com/send?phone=' + phone + '&text=' + encodeURIComponent(text);
    await withChrome(() => page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 })).catch(() => {});
    const st = await pageState(page);
    if (st === 'qr') {
      return 'not logged in: WhatsApp Web is showing a QR code. Open the live view, scan it with the phone that owns the number, then run this again. Nothing was sent.';
    }
    if (st !== 'composer') {
      return 'could not tell whether WhatsApp Web opened the chat for +' + phone + ' (no message box and no QR found). Nothing was sent. Take a screenshot to see what it is showing.';
    }
    if (args.confirm !== true) {
      return 'the chat with +' + phone + ' is open and the text is typed in the box, but NOT sent. Run it again with confirm=true to press send.';
    }
    let clicked = '';
    for (const sel of SEND_SELECTORS) {
      const hit = await withChrome(() => page.evaluate((s) => {
        const el = document.querySelector(s);
        if (!el) return '';
        (el.closest('button') || el).click();
        return s;
      }, sel)).catch(() => '');
      if (hit) { clicked = hit; break; }
    }
    if (!clicked) {
      // the composer also sends on Enter, which is what a person would do
      const ok = await withChrome(() => page.evaluate(() => {
        const box = document.querySelector('footer [contenteditable="true"], div[contenteditable="true"][data-tab="10"]');
        if (!box) return false;
        box.focus();
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        return true;
      })).catch(() => false);
      if (!ok) return 'error: the chat is open but no send button or message box could be found. Nothing was sent.';
      clicked = 'Enter in the message box';
    }
    await new Promise((r) => setTimeout(r, 1500));
    const left = await withChrome(() => page.evaluate(() => {
      const box = document.querySelector('footer [contenteditable="true"], div[contenteditable="true"][data-tab="10"]');
      return box ? String(box.innerText || '').trim().length : -1;
    })).catch(() => -1);
    if (left > 0) return 'pressed send (' + clicked + ') but the box still has text in it, so it may not have gone. Check the chat with a screenshot.';
    return 'sent to +' + phone + ' through WhatsApp Web (' + clicked + ')';
  } catch (e) {
    return 'error: ' + String(e.message || 'WhatsApp Web failed').slice(0, 200);
  }
}

export const WHATSAPP_TOOLS = [{
  type: 'function',
  function: {
    name: 'whatsapp_send',
    description: 'Open a WhatsApp chat in the hub\'s own browser and send a text. Without confirm=true it only types the message and stops, so he can see what would go out first. Needs WhatsApp Web to be logged in once in the hub browser.',
    parameters: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'phone number with country code, digits only' },
        text: { type: 'string', description: 'the message' },
        confirm: { type: 'boolean', description: 'true actually presses send; leave it out to only fill the box' },
      },
      required: ['to', 'text'],
    },
  },
}];
export const WHATSAPP_TOOL_NAMES = new Set(['whatsapp_send']);
export const whatsappTool = (name, a, ctx = {}) => (name === 'whatsapp_send' ? whatsappSend(ctx.sid || 'chat', a) : 'error: unknown whatsapp tool');
