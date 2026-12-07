# WonderTech BI — Autonomous Analytics & Executive Reporting Studio

A 100% free, Windows-native, cloud-ready, and mobile-ready Business Intelligence & AI Analytics platform combining **Metabase + Power BI + Tableau** features in **Full TypeScript + DuckDB** (zero Python, zero JVM, zero WSL).

## Quick Start (Windows)

Double-click **`start-wondertech.bat`** or run:

```powershell
npm run dev
```

- **Web Studio**: `http://localhost:5173`
- **REST API**: `http://localhost:4000`
- **Default Login**: `admin@wondertech.bi` / `admin123`

## Key Capabilities

- **Embedded DuckDB OLAP Engine**: Handles **10 million+ rows** & **10+ merged/connected files** (CSV, Excel `.xlsx`, Parquet, JSON) + live PostgreSQL / MySQL / SQLite connections.
- **Power BI–Style Visual Data Model**: Interactive relationship canvas, DuckDB key-overlap auto-detection, and reusable business measures.
- **Power BI & Tableau Interactive Visuals**: 20+ pure-TypeScript Apache ECharts & TanStack Table visuals (KPI cards w/ sparklines & deltas, Gauges, Bullet, Clustered/Stacked/Horizontal Bars, Line/Area, Combo Dual-Axis, Waterfall Bridge, Donut/Pie, Treemap, Sunburst, Funnel, Scatter/Bubble, Heatmap, Radar, Sankey, Boxplot, Interactive Pivot/Matrix w/ Data Bars & Conditional Formatting).
- **1-Click Automated Analytics**: Zero-DAX Time Intelligence (YoY, MoM, Running Total, Rolling 7/30d, % of Total, Rank), Linear Trendline, Forecasting (+3/+6/+12 periods), Anomaly Detection, Pareto 80/20, Top-N + "Others", **Explain Spike/Drop Waterfall**, and **What-If Parameter Sliders**.
- **5-Stage Human-in-the-Loop Agentic Analyst + Ask Anything AI**: Supports free **Groq, NVIDIA NIM, OpenRouter**, Gemini, OpenAI, Local Ollama, and a **Built-in Offline Smart Auto-Analyst** (works with zero API key).
- **4 Freelance Client Delivery Modes**:
  1. **100% Offline Interactive HTML Report (`.html`)** with bundled ECharts, smart OLAP Cube for million-row datasets, live slicers, cross-filtering, multi-page tabs & optional AES-256 password lock.
  2. **Executive Branded PDF** + **Multi-Sheet Excel (`.xlsx`) Data Pack**.
  3. **Portable Client Project Archive (`.wtbi.json`)** (export & re-import full workspaces).
  4. **Live Hosted Client Share Links (`/share/:token`) & `<iframe>` Embeds** (with password & expiry).

## Hosting Online (Cloud / Docker)

```bash
docker build -t wondertech-bi .
docker run -d -p 4000:4000 -v wondertech_data:/app/data \
  -e JWT_SECRET="$(node -e "console.log(require('crypto').randomBytes(48).toString('hex'))")" \
  --name wondertech-bi wondertech-bi
```

The image runs as `NODE_ENV=production` under a non-root user with a `/api/v1/health` healthcheck. In production the
server refuses to start without a strong `JWT_SECRET`, self-registration is off, CORS is same-origin, and zero-copy
file attach is disabled until `ATTACH_ALLOWED_DIRS` is set. After first login, change or remove the default
`admin@wondertech.bi` account. See `.env.example` for every setting.

## Verification

```bash
npm run build
node scripts/verify-wonderprep.mjs   # WonderPrep engine end-to-end (real DuckDB)
node scripts/verify-security.mjs     # security & regression suite (engine + live HTTP on an isolated data dir)
node scripts/qa-verify.mjs           # KPI accuracy QA against a running API with the sample workspaces
```
