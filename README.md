# WealthPulse

Investment growth and compound interest modeling platform pairing an **Angular 18 (standalone) + TypeScript** app (`frontend/`) with a **Node.js + Express + TypeScript + MongoDB** API (`backend/`).

## Architecture

```mermaid
flowchart LR
    User["Investor"]
    FE["Frontend (Angular 18 Standalone + TS)"]
    API["API (Express + TypeScript)"]
    DB[("MongoDB 7 / Atlas")]

    User --> FE --> API --> DB
```

## Features

- Compound interest projection engine (`POST /api/projections/calculate`)
- Saved investment scenarios with JWT access + HTTP-only refresh rotation (`GET/POST/DELETE /api/scenarios`)
- Zod validation, Pino logging, Swagger UI (`/api-docs`), active `/api/health`, idempotent `npm run seed`

## Demo Credentials

| Role | Email | Password |
| :--- | :--- | :--- |
| Investor | `investor@wealthpulse.io` | `Password123!` |

## Local Setup

```bash
docker compose up -d mongo
cd backend && cp .env.example .env && npm install && npm run seed && npm run dev
cd ../frontend && cp .env.example .env && npm install && npm start
```
