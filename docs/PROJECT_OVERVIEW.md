# ChatSpark — Project Overview

## Source baseline

This document describes the repository snapshot supplied as `ChatSpark-master.zip` (archive entries dated 2026-09-02). It is a source snapshot, not a claim about any later working-tree changes. Re-check the current repository before implementing features.

## Product

ChatSpark is a browser-based, real-time messaging application. The supplied README describes direct and group conversation concepts, user authentication, public user profiles, privacy-aware presence, message delivery/read status, Markdown message rendering, and account deletion.

## Verified application areas

### Frontend

- Next.js App Router application in `client/`.
- Authentication pages: sign-in, sign-up, onboarding, forgot password, and reset password.
- Protected chat and profile routes.
- Public profile route at `client/app/(user)/[username]/`.
- Chat feature components, container, hook, services, Zustand stores, and utilities under `client/features/chat/`.
- Profile and public-user feature modules under `client/features/profile/` and `client/features/user/`.
- Shared API client at `client/api/axios.ts` and Socket.IO client at `client/lib/socket.ts`.

### Backend

- Express application bootstrapped in `server/src/index.ts`.
- MongoDB connection through Mongoose in `server/src/config/db.ts`.
- REST route/controller/service/model layers.
- Socket.IO authentication and event handlers in `server/src/socket/`.
- Cloudinary configuration in `server/src/config/cloudinary.ts`.
- Message encryption utilities in `server/src/utils/encryption.ts` and additional crypto files under `server/src/lib/crypto/`.

## Technology actually declared in package manifests

| Area | Declared dependency / tool |
|---|---|
| Frontend framework | Next.js `^15.3.3` |
| UI runtime | React / React DOM `^19.2.3` |
| Language | TypeScript `^5` |
| State | Zustand `^5.0.11` |
| HTTP | Axios `1.13.6` |
| Realtime | socket.io-client `^4.8.3` |
| Message list | react-virtuoso `^4.18.4` |
| Markdown | react-markdown, remark-gfm, highlight.js |
| Backend | Express `^5.2.1` |
| Database ODM | Mongoose `^9.2.4` |
| Realtime server | Socket.IO `^4.8.3` |
| Authentication primitives | NextAuth.js `^4.24.13`, jsonwebtoken, bcryptjs |
| Upload/storage integration | Cloudinary, multer, multer-storage-cloudinary |
| Email dependencies | `@getbrevo/brevo` and `nodemailer` are both declared |

The README's technology table says Next.js 16, but the supplied `client/package.json` declares Next.js `^15.3.3`. The README lists Nodemailer as the email technology, while `server/src/utils/mail.ts` must be inspected to determine the active implementation; the package manifest contains both Brevo and Nodemailer dependencies.

## Core behaviors evidenced in source

- Credentials and OAuth authentication mint JWTs on Render. The Next.js gateway or OAuth callback places the JWT in the HttpOnly application cookie.
- Backend HTTP authentication verifies the JWT delivered by the authenticated Next.js gateway.
- Socket.IO authenticates each new connection with a short-lived, single-use ticket.
- Messages are stored with encrypted content fields and decrypted by backend code before being returned/emitted.
- Chat UI uses optimistic message insertion with a temporary client-side ID and later reconciliation using `tempId`.
- Socket presence tracks multiple sockets per user in an in-memory map.
- Message edit, unsend, and per-user deletion endpoints exist in the supplied backend routes.
- User profile, privacy, notification, username, block/unblock, and account deletion routes exist.

## Offline support

The current source includes a native account- and transition-scoped IndexedDB layer, explicitly saved encrypted read-only snapshots, an encrypted durable outgoing-message outbox, and reconnect synchronization through the existing authorized conversation and history APIs. Offline reload fails closed unless a verified online session is established again. There is no service worker or general automatic private-message cache. See [offline implementation progress](OFFLINE_PROGRESS.md) for current scope and limits.

The supplied roadmap lists file/image sharing, group administration, message search, push notifications, and end-to-end encryption as roadmap items. Do not describe these as implemented merely because they appear in the README.

## Run commands

See the package scripts in `client/package.json` and `server/package.json`. Client scripts include `dev`, `build`, `start`, and `lint`. Server scripts include `dev`, `build`, and `start`. Neither manifest defines a test script in this snapshot.
