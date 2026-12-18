<!-- Don't delete it -->
<div name="readme-top"></div>

<!-- Organization Logo -->
<div align="center" style="display: flex; align-items: center; justify-content: center; gap: 16px;">
  <img alt="AOSSIE" src="public/aossie-logo.svg" width="175">
  <img alt="ThruBox" src="public/thrubox-logo.svg" width="175" />
</div>

&nbsp;

<!-- Organization Name -->
<div align="center">

[![Static Badge](https://img.shields.io/badge/aossie.org-228B22?style=for-the-badge&labelColor=FFC517)](https://aossie.org/)

</div>

<!-- Organization/Project Social Handles -->
<p align="center">
<!-- Telegram -->
<a href="https://t.me/StabilityNexus">
<img src="https://img.shields.io/badge/Telegram-black?style=flat&logo=telegram&logoColor=white&logoSize=auto&color=24A1DE" alt="Telegram Badge"/></a>
&nbsp;&nbsp;
<!-- X (formerly Twitter) -->
<a href="https://x.com/aossie_org">
<img src="https://img.shields.io/twitter/follow/aossie_org" alt="X (formerly Twitter) Badge"/></a>
&nbsp;&nbsp;
<!-- Discord -->
<a href="https://discord.gg/hjUhu33uAn">
<img src="https://img.shields.io/discord/1022871757289422898?style=flat&logo=discord&logoColor=white&logoSize=auto&label=Discord&labelColor=5865F2&color=57F287" alt="Discord Badge"/></a>
&nbsp;&nbsp;
<!-- LinkedIn -->
<a href="https://www.linkedin.com/company/aossie/">
  <img src="https://img.shields.io/badge/LinkedIn-black?style=flat&logo=LinkedIn&logoColor=white&logoSize=auto&color=0A66C2" alt="LinkedIn Badge"></a>
&nbsp;&nbsp;
<!-- Youtube -->
<a href="https://www.youtube.com/@AOSSIE-Org">
  <img src="https://img.shields.io/youtube/channel/subscribers/UCKVVLbawY7Gej_3o2WKsoiA?style=flat&logo=youtube&logoColor=white%20&logoSize=auto&labelColor=FF0000&color=FF0000" alt="Youtube Badge"></a>
</p>


<p align="center">
  <a href="https://scorecard.dev/viewer/?uri=github.com/AOSSIE-Org/ThruBox-Client">
    <img src="https://api.scorecard.dev/projects/github.com/AOSSIE-Org/ThruBox-Client/badge" alt="OpenSSF Scorecard"/>
  </a>
  &nbsp;&nbsp;
  <a href="./BestPracticesChecklist.md">
    <img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2FAOSSIE-Org%2FThruBox-Client%2Fmain%2Fchecklist-status.json&query=%24.percent&suffix=%25&label=Best%20Practices&logo=openssf" alt="Best Practices"/>
  </a>
  &nbsp;&nbsp;
  <a href="https://github.com/gitleaks/gitleaks">
    <img src="https://img.shields.io/badge/protected%20by-gitleaks-blue" alt="Protected by Gitleaks"/>
  </a>
</p>

---

<div align="center">
<h1>ThruBox Client SDK</h1>
</div>

A **zero-dependency** TypeScript SDK for the [ThruBox Server](https://github.com/AOSSIE-Org/ThruBox-Server). Send, receive, and manage encrypted messages with a simple API. Works in Node.js 18+ and modern browsers.

---

## 🚀 Features

- **Zero Runtime Dependencies**: Only devDependencies for build/test
- **Typed Errors**: Specific error classes for rate limiting, payload size, not found, etc.
- **Automatic Retry**: Exponential backoff on 5xx and network errors for GET requests, and for `send()` when `retrySend` is enabled
- **Polling**: Built-in `poll()` helper with a stop function
- **Dual Format**: Ships ESM + CJS with TypeScript declarations
- **Tiny**: ~2.5 KB minified

---

## 💻 Tech Stack

- TypeScript 5+
- tsup (build)
- Vitest (testing)
- Native `fetch` API (no HTTP library dependency)

---

## 🍀 Getting Started

### Install

```bash
npm install @aossie-org/thrubox-client
```

### Quick Start

```typescript
import { RelayClient } from '@aossie-org/thrubox-client';

const relay = new RelayClient('https://relay.example.com');

// Send an encrypted message
await relay.send({
  to: '0xRecipientWallet',
  from: '0xSenderWallet',
  payload: encryptedBase64String,
});

// Receive messages
const messages = await relay.receive('0xMyWallet');

// Later, fetch only what arrived since
const lastSeq = messages.at(-1)?.seq ?? 0;
const fresh = await relay.receive('0xMyWallet', { after: lastSeq });
```

Messages stay on the relay until they expire (the server's `ttl_days`); there is no way to delete them.

---

## 🛠️ Development

To build and test the SDK itself (not just consume it):

```bash
git clone https://github.com/AOSSIE-Org/ThruBox-Client.git
cd ThruBox-Client
npm install

npm run build     # build ESM + CJS output with tsup
npm test          # run the Vitest suite
npm run coverage  # run tests with coverage
npm run lint      # ESLint
```

---

## 📖 API Reference

### `new RelayClient(baseUrl, options?)`

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `apiKey` | `string` | — | API key for authenticated servers |
| `timeout` | `number` | `10000` | Request timeout in ms |
| `retries` | `number` | `3` | Retry attempts on network errors, timeouts and 5xx. Used by `receive()` and `health()`, and by `send()` only when `retrySend` is on |
| `retrySend` | `boolean` | `false` | Let `send()` retry on network errors, timeouts and 5xx. Turn on only for ThruBox Server 1.0+ (see below) |

### `relay.send(params): Promise<Message>`

Send an encrypted message to the relay. The returned message carries the server-assigned `id` and, on ThruBox Server 1.0 or later, its `seq`. On those servers sending an identical message twice is safe: it is stored once and the existing message is returned.

`send()` is not retried by default. Pass `retrySend: true` to have it use `retries` and backoff on network errors, timeouts and 5xx responses, which helps on flaky mobile networks or proxies that return occasional 502/503. 401, 413, 429 and other 4xx responses still fail immediately. Leave it off for servers older than 1.0: they give every send a new random ID, so a retried send could be stored twice.

```typescript
const relay = new RelayClient('https://relay.aossie.org', { retries: 3, retrySend: true });
```

### `relay.receive(address, options?): Promise<Message[]>`

Fetch messages for a wallet address, oldest first.

| Option | Type | Description |
|--------|------|-------------|
| `after` | `number` | Only return messages whose `seq` is greater than this |
| `limit` | `number` | Return at most this many messages (1–1000). A full page means there may be more: ask again with `after` set to the last `seq` |

On ThruBox Server 1.0 or later, every message has a `seq`: its position in the mailbox (1, 2, 3, …). It only increases and is never reused, so remembering the highest `seq` you have handled and passing it as `after` gives you exactly the new messages. Each device keeps its own cursor. Older servers send no `seq` and ignore `after` and `limit`, returning the whole mailbox.

### `relay.poll(address, callback, options?): () => void`

Auto-poll for new messages. Returns a stop function.

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `intervalMs` | `number` | `10000` | Time between polls |
| `onError` | `(error) => void` | logs | Called when a poll or the callback fails |
| `after` | `number` | — | Turns on cursor tracking, starting from this `seq` (`0` for the whole mailbox) |

Without `after`, every poll passes the whole mailbox to the callback. With `after`, each poll fetches only messages newer than the cursor, and the cursor moves forward once the callback returns (or its promise resolves). If the callback throws or rejects, the cursor stays put and the same messages are delivered again on the next poll, so a failed save is retried rather than lost.

```typescript
const stop = relay.poll('0xMyWallet', async (messages) => {
  await saveLocally(messages); // throw to have them delivered again
}, { intervalMs: 5000, after: 0 });

// Later: stop polling
stop();
```

The next poll is scheduled after the callback finishes, so polls never overlap.

### `relay.health(): Promise<HealthResponse>`

Check server health.

---

## ⚠️ Error Handling

```typescript
import { RelayRateLimitError, RelayPayloadTooLargeError } from '@aossie-org/thrubox-client';

try {
  await relay.send({ to, from, payload });
} catch (e) {
  if (e instanceof RelayRateLimitError) {
    console.log(`Rate limited. Retry after ${e.retryAfter}s`);
  }
  if (e instanceof RelayPayloadTooLargeError) {
    console.log('Payload exceeds server limit');
  }
}
```

---

## 🔗 Repository Links

1. [ThruBox Client](https://github.com/AOSSIE-Org/ThruBox-Client) — This repository (TypeScript SDK)
2. [ThruBox Server](https://github.com/AOSSIE-Org/ThruBox-Server) — Go relay server

---

## 🙌 Contributing

⭐ Don't forget to star this repository if you find it useful! ⭐

Thank you for considering contributing to this project! Contributions are highly appreciated and welcomed. To ensure smooth collaboration, please refer to our [Contribution Guidelines](./CONTRIBUTING.md).

---

## ✨ Maintainers

- [Bruno](https://github.com/Zahnentferner)
- [Atharva](https://github.com/Atharva0506)

---

## 📍 License

This project is licensed under the GNU General Public License v3.0.
See the [LICENSE](LICENSE) file for details.

---

## 💪 Thanks To All Contributors

Thanks a lot for spending your time helping ThruBox grow. Keep rocking 🥂

[![Contributors](https://contrib.rocks/image?repo=AOSSIE-Org/ThruBox-Client)](https://github.com/AOSSIE-Org/ThruBox-Client/graphs/contributors)

© 2025 AOSSIE
