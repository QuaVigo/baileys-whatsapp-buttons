// Throwaway test: does an unofficial Baileys button message render, and do taps come back?
// Use a personal / test number only. Never pair a production or client number here.
//
// Run:  npm start   → scan the QR with your own WhatsApp → type a command:
//   a     buttons, variant A (viewOnce wrapper + biz node)   ← most likely to render
//   b     buttons, variant B (plain interactiveMessage + biz node)
//   c     buttons, variant C (viewOnce wrapper, no biz node)
//   t     plain text control message (proves sending works at all)
//   q     quit
import 'dotenv/config';
import { Boom } from '@hapi/boom';
import makeWASocket, {
  DisconnectReason,
  fetchLatestWaWebVersion,
  generateWAMessageFromContent,
  makeCacheableSignalKeyStore,
  proto,
  useMultiFileAuthState,
  type BinaryNode,
  type WASocket,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import qrcode from 'qrcode-terminal';
import readline from 'node:readline';

const logger = pino({ level: 'warn' });
let sock: WASocket | undefined;
let target = '';

const BIZ_NODE: BinaryNode = {
  tag: 'biz',
  attrs: {},
  content: [
    {
      tag: 'interactive',
      attrs: { type: 'native_flow', v: '1' },
      content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }],
    },
  ],
};

function interactive(variant: string): proto.Message.IInteractiveMessage {
  const order = 'TEST-' + Math.floor(Math.random() * 9000 + 1000);
  return {
    header: { title: `Button test ${variant.toUpperCase()}`, hasMediaAttachment: false },
    body: { text: `⚠️ Order ${order} – QTY missing\nWhat should the bot do?` },
    footer: { text: 'Baileys button test' },
    nativeFlowMessage: {
      buttons: [
        { name: 'quick_reply', buttonParamsJson: JSON.stringify({ display_text: '✅ Post', id: `POST:${order}` }) },
        { name: 'quick_reply', buttonParamsJson: JSON.stringify({ display_text: '✏️ Hold', id: `HOLD:${order}` }) },
        { name: 'quick_reply', buttonParamsJson: JSON.stringify({ display_text: '❌ Skip', id: `SKIP:${order}` }) },
      ],
      messageParamsJson: '',
    },
  };
}

async function sendButtons(variant: 'a' | 'b' | 'c') {
  const s = sock!;
  const im = interactive(variant);
  const content: proto.IMessage =
    variant === 'b'
      ? { interactiveMessage: im }
      : {
          viewOnceMessage: {
            message: {
              messageContextInfo: { deviceListMetadataVersion: 2, deviceListMetadata: {} },
              interactiveMessage: im,
            },
          },
        };
  const msg = generateWAMessageFromContent(target, content, { userJid: s.user!.id });
  await s.relayMessage(target, msg.message!, {
    messageId: msg.key.id!,
    additionalNodes: variant === 'c' ? [] : [BIZ_NODE],
  });
  console.log(`→ sent variant ${variant.toUpperCase()} (id ${msg.key.id}). Check the phone: do 3 buttons show?`);
}

function handleIncoming(m: proto.IWebMessageInfo) {
  const msg = m.message;
  if (!msg) return;
  const from = m.key?.remoteJid;
  const native = msg.interactiveResponseMessage?.nativeFlowResponseMessage;
  if (native) {
    let id = '?';
    try {
      id = JSON.parse(native.paramsJson || '{}').id ?? '?';
    } catch {}
    console.log(`\n✅ BUTTON TAP from ${from}: id=${id}  (text: "${msg.interactiveResponseMessage?.body?.text ?? ''}")`);
    void sock!.sendMessage(from!, { text: `Got your tap: ${id}` });
    return;
  }
  if (msg.buttonsResponseMessage || msg.templateButtonReplyMessage) {
    console.log('\n✅ OLD-STYLE BUTTON TAP:', JSON.stringify(msg.buttonsResponseMessage ?? msg.templateButtonReplyMessage));
    return;
  }
  const text = msg.conversation ?? msg.extendedTextMessage?.text;
  if (text && !m.key?.fromMe) console.log(`\n(text from ${from}): ${text}`);
}

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState('auth');
  // Baileys rc14's built-in WhatsApp Web version is outdated and gets 405: ask web.whatsapp.com.
  let version: [number, number, number] | undefined;
  try {
    const r = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(10_000) });
    if (r.isLatest) version = r.version;
    console.log(`WhatsApp Web version: ${r.version.join('.')}${r.isLatest ? '' : ' (lookup failed, Baileys default)'}`);
  } catch (e) {
    console.log('Version lookup failed, using Baileys default:', (e as Error).message);
  }
  sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, logger) },
    logger,
    markOnlineOnConnect: false,
    getMessage: async () => undefined,
  });
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('messages.upsert', ({ messages }) => messages.forEach(handleIncoming));
  sock.ev.on('connection.update', (u) => {
    if (u.qr) {
      console.log('\nOn YOUR phone: WhatsApp > Settings > Linked Devices > Link a device, then scan:\n');
      qrcode.generate(u.qr, { small: true });
    }
    if (u.connection === 'open') {
      const self = sock!.user!.id.split(':')[0].split('@')[0];
      const t = (process.env.TARGET || '').replace(/\D/g, '') || self;
      target = `${t}@s.whatsapp.net`;
      console.log(`\nConnected as ${self}. Sending tests to ${t}.`);
      console.log('Commands: a | b | c (button variants), t (plain text), q (quit)');
    }
    if (u.connection === 'close') {
      const code = (u.lastDisconnect?.error as Boom | undefined)?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        console.log('Logged out. Delete the auth/ folder and run again to re-pair.');
        process.exit(2);
      }
      console.log(`Connection closed (${code}), reconnecting in 3s…`);
      setTimeout(start, 3000);
    }
  });
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  const cmd = line.trim().toLowerCase();
  if (!sock || !target) return console.log('Not connected yet.');
  try {
    if (cmd === 'a' || cmd === 'b' || cmd === 'c') await sendButtons(cmd);
    else if (cmd === 't') {
      await sock.sendMessage(target, { text: 'Plain text control message from button test.' });
      console.log('→ sent plain text');
    } else if (cmd === 'q') {
      sock.end(undefined);
      process.exit(0);
    } else if (cmd) console.log('Commands: a | b | c | t | q');
  } catch (e) {
    console.error('Send failed:', (e as Error).message);
  }
});

void start();
