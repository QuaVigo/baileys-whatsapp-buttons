# Baileys WhatsApp Buttons — test

A small, self-contained experiment by **QuaVigo**: can a [Baileys](https://github.com/WhiskeySockets/Baileys)
(unofficial WhatsApp Web) client send **real tappable WhatsApp buttons**, and can it read the
tap back?

> ⚠️ **Unofficial and experimental.** WhatsApp only supports buttons officially through the
> [WhatsApp Business Cloud API](https://developers.facebook.com/docs/whatsapp/cloud-api).
> What this repo does relies on undocumented message types that WhatsApp can change or block
> at any time. Sending them from an unofficial client may get a number restricted.
> **Use a personal or throwaway number only — never a production or customer number.**

---

## Why this exists

Baileys `sendMessage()` no longer offers a button or list message type, and WhatsApp stopped
rendering the old `buttonsMessage` / `listMessage` for non-business clients. WhatsApp's own
apps still use a newer type — `interactiveMessage` with a `nativeFlowMessage` — for business
buttons. This repo builds that message by hand and sends it through Baileys' lower-level
`relayMessage()` to see whether phones draw the buttons.

Use case we were testing: an alert like *"Order X – quantity missing"* with
**✅ Post / ✏️ Hold / ❌ Skip** buttons, where the tap tells the bot exactly which action to
take on which order.

---

## Libraries

| Package | Version | Used for |
|---|---|---|
| [`@whiskeysockets/baileys`](https://www.npmjs.com/package/@whiskeysockets/baileys) | `7.0.0-rc14` | WhatsApp Web socket, Signal encryption, `generateWAMessageFromContent`, `relayMessage`, `fetchLatestWaWebVersion` |
| [`qrcode-terminal`](https://www.npmjs.com/package/qrcode-terminal) | `^0.12.0` | Prints the pairing QR in the terminal |
| [`pino`](https://www.npmjs.com/package/pino) | `^9` | Logger Baileys requires (kept at `warn`) |
| [`@hapi/boom`](https://www.npmjs.com/package/@hapi/boom) | `^10` | Reading the disconnect status code |
| [`dotenv`](https://www.npmjs.com/package/dotenv) | `^17` | Loads `TARGET` from `.env` |
| [`tsx`](https://www.npmjs.com/package/tsx) | `^4` | Runs the TypeScript directly (no build step) |

Node.js 20+ (ES modules).

---

## How the button message is sent

All the logic is in [`src/test.ts`](src/test.ts).

### 1. Connect (with the current WhatsApp Web version)

```ts
const { state, saveCreds } = await useMultiFileAuthState('auth');
const r = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(10_000) });
const sock = makeWASocket({ version: r.version, auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, logger) }, logger });
```

Baileys ships with a hard-coded WhatsApp Web version. When it gets old, WhatsApp refuses the
connection with **405** in a loop. Fetching the current version from `web.whatsapp.com` before
connecting fixes it.

### 2. Build the interactive message

```ts
const interactiveMessage = {
  header: { title: 'Button test', hasMediaAttachment: false },
  body:   { text: '⚠️ Order TEST-1234 – QTY missing\nWhat should the bot do?' },
  footer: { text: 'Baileys button test' },
  nativeFlowMessage: {
    buttons: [
      { name: 'quick_reply', buttonParamsJson: JSON.stringify({ display_text: '✅ Post', id: 'POST:TEST-1234' }) },
      { name: 'quick_reply', buttonParamsJson: JSON.stringify({ display_text: '✏️ Hold', id: 'HOLD:TEST-1234' }) },
      { name: 'quick_reply', buttonParamsJson: JSON.stringify({ display_text: '❌ Skip', id: 'SKIP:TEST-1234' }) },
    ],
    messageParamsJson: '',
  },
};
```

Each button's `id` is what comes back on a tap, so it carries the action **and** the record id.

### 3. Wrap it and relay it with a `biz` node

```ts
const msg = generateWAMessageFromContent(jid, {
  viewOnceMessage: { message: {
    messageContextInfo: { deviceListMetadataVersion: 2, deviceListMetadata: {} },
    interactiveMessage,
  }},
}, { userJid: sock.user!.id });

await sock.relayMessage(jid, msg.message!, {
  messageId: msg.key.id!,
  additionalNodes: [{
    tag: 'biz', attrs: {},
    content: [{ tag: 'interactive', attrs: { type: 'native_flow', v: '1' },
      content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }] }],
  }],
});
```

- `sendMessage()` can't send this type, so the message is generated with
  `generateWAMessageFromContent` and sent with `relayMessage`.
- The extra **`biz` → `interactive` → `native_flow`** node on the stanza is what tells the
  receiving app to treat it as a business interactive message and draw the buttons.
- The **`viewOnceMessage`** wrapper is a known trick that makes more phone versions render it.

### 4. Read the tap

```ts
sock.ev.on('messages.upsert', ({ messages }) => {
  for (const m of messages) {
    const native = m.message?.interactiveResponseMessage?.nativeFlowResponseMessage;
    if (native) {
      const { id } = JSON.parse(native.paramsJson || '{}');   // e.g. "POST:TEST-1234"
    }
  }
});
```

A tap arrives as a normal incoming message with `interactiveResponseMessage`; the button's
`id` is inside `nativeFlowResponseMessage.paramsJson`.

---

## The three variants

| Command | Wrapper | `biz` node | Notes |
|---|---|---|---|
| `a` | `viewOnceMessage` | yes | Most likely to render on phones |
| `b` | none | yes | Plain `interactiveMessage` |
| `c` | `viewOnceMessage` | no | Checks whether the `biz` node matters |
| `t` | — | — | Plain text control message |

### What we have seen so far

- **WhatsApp Web / Desktop** show variants `a` and `c` as *"You received a view once message…
  you can only open it on your phone"*. Web/Desktop never open view-once messages, so the buttons
  (and the text) are **not visible there**.
- Rendering on phones varies by WhatsApp version and Android vs iPhone — record your results.
- Takeaway for a real bot: send the details as a **normal text message** as well, so anyone
  on a laptop still sees them; treat the buttons as a phone-only extra.

---

## Run it

```bash
git clone https://github.com/QuaVigo/baileys-whatsapp-buttons.git
cd baileys-whatsapp-buttons
npm install
cp .env.example .env      # TARGET = the number that receives the test (digits, with country code)
npm start
```

1. Scan the QR with **your own** WhatsApp: *Settings → Linked Devices → Link a device*.
2. Type `t` (plain text), then `a`, `b`, `c`.
3. Tap a button on the receiving **phone**. The terminal prints
   `✅ BUTTON TAP from … id=POST:TEST-1234` and the bot replies *"Got your tap"*.

Leave `TARGET` empty to send to the paired number itself ("Message yourself"); taps there may
not register, so a second phone is better.

## Clean up

Unlink the device on your phone (*Linked Devices*), then delete the `auth/` folder — it holds
the WhatsApp session and must never be committed (it is in `.gitignore`).

---

## The reliable alternative

If buttons must work everywhere, use the official **WhatsApp Business Cloud API**
(quick-reply buttons in an approved message template, taps delivered by webhook). It needs a
separate number and Meta business setup, but it is supported and will not break.
Inside Baileys, **polls** (`sendMessage(jid, { poll: … })`) are the closest supported
alternative and render on every client.
