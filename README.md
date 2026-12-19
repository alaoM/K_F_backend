# K&F Backend API (NestJS)

Multi-vendor fashion marketplace API built with NestJS 11, TypeORM (MySQL), BullMQ/Redis, ZeptoMail, Paystack, and Flutterwave.

## Core Modules
- **Auth & Users** (`/auth`, `/users`): JWT access/refresh rotation, email verification, password reset, TOTP 2FA, seller verification queue.
- **Catalog & Stores** (`/products`, `/categories`, `/seller`, `/reviews`, `/uploads`): 5-generation categories, product variants (color/size/SKU), bulk product creation, public & admin product catalogs, image/media uploads.
- **Orders, Escrow & Disputes** (`/orders`, `/disputes`): Transactional order creation with stock locking, unpaid order cancellation + stock restoration, item shipment, delivery confirmation & escrow release, dispute mediation & refund/release settlement.
- **Payments & Wallets** (`/payment-gateways`, `/wallet`): Paystack & Flutterwave initialization, verification, webhooks, bank resolution, refunds, seller escrow wallets, withdrawal requests & admin payout approval.
- **Notifications, Analytics, Blog & Newsletter** (`/notifications`, `/system-settings`, `/tracking`, `/discovery`, `/blog`, `/newsletter`): Real-time SSE notifications, platform & seller analytics, activity tracking, personalized discovery, blog & contact inquiries.

## Setup
```bash
cp .env.example .env
npm install
npm run start:dev
```
Server runs on `http://localhost:4002`.

## Database Migrations
`synchronize` is enabled only when `APP_ENVIRONMENT=dev` (or `DB_SYNCHRONIZE=true`). For production, set `DB_SYNCHRONIZE=false` and run TypeORM migrations:
```bash
npm run migration:generate -- src/database/migrations/InitSchema
npm run migration:run
```

## Scripts
- `npm run start:dev` — Development watch server
- `npm run build` — Compile production bundle to `dist/`
- `npm run test` — Run Jest unit tests
- `npm run lint` — Lint & fix TypeScript sources
