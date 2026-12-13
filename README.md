# FinLedger Pro — Multi-Business P&L & Expense Tracker PWA

Offline-first Progressive Web App for multi-business Profit & Loss tracking, GST Output vs. Input Tax Credit (ITC) reporting, recurring bills, and real-time MongoDB Cloud Sync.

## Features
- **Obsidian & Champagne Gold Executive Theme** (Dark & Light modes)
- **Multi-Business P&L & KPI Drill-Downs** (Gross Revenue, Total Expenses, Net Profit, MoM deltas, by Business / Category / Payment Mode)
- **Offline-First + MongoDB Two-Way Sync** (`IndexedDB` + `localStorage` + `/api/sync` with outbox queue and conflict-safe timestamps)
- **Refresh & Live Sync** (Topbar Refresh button & keyboard shortcut `R`)
- **Monthly Expense Ceiling Tracker** & **Cash vs. Bank / UPI Flow**
- **Full Transaction Ledger** (Add, Edit, Copy, Delete, Bulk Select/Delete, Search, Mode/Category filters, Sort, Filtered Summary, CSV Export)
- **Reports & Official Indian P&L Schedule** (Net Profit Trend, Expense & Income Donuts, Business Performance, GST ITC Tracker, Print / PDF)
- **Vercel Serverless & Local Node Support** (`/api/*` Web Standard handlers + `server.js`)

## Quick Start (Local)
```bash
npm install
cp .env.example .env.local
# Add your MONGODB_URI inside .env.local
npm start
```
Open `http://localhost:3000`.

## Testing
```bash
npm test
```

## Deploy to Vercel
1. Push this repository to GitHub (private repo recommended).
2. Import the project in Vercel.
3. Add `MONGODB_URI` (and optional `MONGODB_DB=finledger_pro`) in Vercel Project Environment Variables.
4. Deploy.
