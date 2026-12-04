# 🛡️ Instabox Sentinel

[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020?style=for-the-badge&logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/)
[![Cost](https://img.shields.io/badge/Cost-$0%2Fmonth-2EA043?style=for-the-badge)](https://workers.cloudflare.com/)
[![Cron](https://img.shields.io/badge/Heartbeat-Every%205%20Min-0969DA?style=for-the-badge)](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
[![Alerts](https://img.shields.io/badge/Alerts-ntfy.sh-8957E5?style=for-the-badge)](https://ntfy.sh/)

**Instabox Sentinel** is a lightweight, 100% free, serverless keep-alive bot running on **Cloudflare Workers**. It keeps a free-tier **Instabox** Linux machine online 24/7 by defeating both platform auto-pause timers—with zero cooldown penalties—and sends instant push alerts to your phone via **ntfy.sh**.

---

## ⚡ The Problem & How Sentinel Solves It

Free-tier Instabox machines automatically pause under two separate limits:
1. **30-Minute Idle Pause:** If no active session or traffic is detected for 30 minutes, Instabox pauses the machine.
2. **Max-Run Cooldown Lockout:** Every run starts with a 120-minute timer (up to 480 minutes under heavy load). If the timer hits zero, Instabox force-pauses the machine and locks it in a **5 to 135-minute cooldown**.

Because a paused machine cannot wake itself, **Instabox Sentinel** lives outside Instabox on Cloudflare's edge network and wakes up every **5 minutes** to:
- **Renew a 30-minute Activity Lease** so the idle timer never hits zero.
- **Proactively cycle (`suspend` → `resume`)** when **20 minutes or fewer** remain—resetting the run timer in ~1–5 seconds with **zero cooldown** while preserving running processes in memory.
- **Auto-recover** the machine within 5 minutes if it is ever manually paused or stopped.
- **Alert your phone** via `ntfy.sh` only when actions or errors occur (zero spam).

---

## 🏗️ System Architecture

```mermaid
flowchart LR
    subgraph CF["☁️ Cloudflare Workers (Free Tier)"]
        CRON["⏰ Cron Trigger<br/>Every 5 Minutes"] --> WORKER["🤖 Instabox Sentinel<br/>Stateless Worker"]
        SECRETS["🔐 Encrypted Secrets<br/>API Key • Machine ID • ntfy Topic"] -.-> WORKER
    end

    subgraph IB["📦 Instabox Platform (Free Tier)"]
        API["🌐 Instabox REST API<br/>api.instabox.sh"] --> VM["🖥️ Linux Machine<br/>4 vCPU • 8 GiB RAM"]
    end

    subgraph PHONE["📱 Your Phone"]
        NTFY["🔔 ntfy.sh Push App<br/>P3 / P4 / P5 Alerts"]
    end

    WORKER -- "1. GET Status<br/>2. PUT 30m Lease<br/>3. POST Suspend/Resume" --> API
    WORKER -- "4. Event & Error Alerts" --> NTFY
```

---

## 🧠 5-Minute Decision Engine

Every 5 minutes, Sentinel inspects live telemetry directly from Instabox (no database required) and routes through this decision tree:

```mermaid
flowchart TD
    START(["⏰ 5-Min Cron Tick"]) --> GET["GET /v1/machines/{id}"]
    GET --> CHECK_OK{"API 200 OK?"}
    CHECK_OK -- "No" --> ERR_P5["🚨 Send P5 Urgent Alert"]
    CHECK_OK -- "Yes" --> STATE{"Check Machine State"}

    STATE -- "Transitioning<br/>(suspending/resuming/starting)" --> SKIP["⏭️ Skip Tick Cleanly"]
    STATE -- "Active Cooldown<br/>(cooldownUntil > now)" --> CD_P5["⚠️ Send P5 Cooldown Alert"]
    STATE -- "Error / Deleted" --> ERR_P5

    STATE -- "🟢 running" --> LEASE["PUT 30-Min Activity Lease"]
    LEASE --> CALC["Calculate minutesLeft<br/>(runStartedAt + maxRunMinutes - now)"]
    CALC --> MARGIN{"minutesLeft <= MARGIN_MIN?"}
    MARGIN -- "No (> 20 min left)" --> OK(["✅ Done — Machine Healthy"])
    MARGIN -- "Yes (<= 20 min left)" --> CYCLE["🔄 POST /suspend → Poll<br/>→ POST /resume → Poll<br/>→ Renew Lease"]
    CYCLE --> P3["🔔 Send P3 Alert<br/>(Instabox machine cycled)"]

    STATE -- "🟡 suspended" --> RESUME["⚡ POST /resume → Poll<br/>→ Renew Lease"]
    RESUME --> P4_WAKE["🔔 Send P4 High Alert<br/>(Instabox machine woke)"]

    STATE -- "🔴 stopped" --> START_VM["⚡ POST /start → Poll<br/>→ Renew Lease"]
    START_VM --> P4_START["🔔 Send P4 High Alert<br/>(Machine rebooted fresh)"]
```

---

## 🔔 Phone Alert Priorities (`ntfy.sh`)

Sentinel stays silent during routine healthy checks (~288 ticks/day) and only notifies your phone when something meaningful happens:

| Priority | Level | Tag | When It Fires |
| :---: | :--- | :---: | :--- |
| **3** | Default | `🔄` | Proactive zero-cooldown cycle completed (includes downtime in seconds) |
| **4** | High | `⚡` / `⚠️` | Machine was found `suspended` or `stopped` and automatically recovered |
| **5** | Urgent | `🚨` | API/auth failure, active cooldown lockout, failed operation, or `error` state |

---

## 🚀 Quick Start (Deploy Your Own Copy)

This repository is **100% portable**—no secrets or personal IDs are stored in the code. Anyone can deploy their own independent Sentinel in under 5 minutes.

<details>
<summary><strong>1. Prerequisites (Click to expand)</strong></summary>

- **Node.js** (v18+) installed on your computer.
- A free **[Cloudflare](https://dash.cloudflare.com)** account (no credit card required).
- Your Instabox **Machine ID** (`m_...`).
- A restricted Instabox **API Key** (`ibk_...`) with **`Machines: Write`** (includes Read) — **never** enable `Machines: Delete`.
- The free **[ntfy](https://ntfy.sh)** phone app subscribed to a long, random, private topic name (treat it like a password).

</details>

<details>
<summary><strong>2. Clone, Install & Authenticate (Click to expand)</strong></summary>

```bash
git clone https://github.com/Hrishithm/Instabox-sentinel.git
cd Instabox-sentinel
npm install
npx wrangler login
```

</details>

<details>
<summary><strong>3. Upload Your 3 Encrypted Cloudflare Secrets (Click to expand)</strong></summary>

Run these three commands one by one and paste your own values when prompted (input stays hidden and encrypted in Cloudflare's vault):

```bash
npx wrangler secret put INSTABOX_API_KEY
npx wrangler secret put MACHINE_ID
npx wrangler secret put NTFY_TOPIC
```

</details>

<details>
<summary><strong>4. Deploy Live & Monitor Logs (Click to expand)</strong></summary>

Deploy the Worker and its 5-minute cron schedule to Cloudflare:

```bash
npm run deploy
```

*(Optional)* Watch real-time logs in your terminal (press `Ctrl + C` to exit — the bot keeps running in the cloud):

```bash
npm run tail
```

You can also view 7-day rolling log history anytime in **Cloudflare Dashboard → Workers & Pages → `instabox-keepalive-bot` → Observability**.

</details>

---

## ⚙️ Configuration Reference

Non-secret settings live in `wrangler.toml`:

| Variable | Default | Description |
| :--- | :---: | :--- |
| `MARGIN_MIN` | `"20"` | Minutes before `maxRunMinutes` expires to trigger a proactive pause/resume cycle. |
| `DRY_RUN` | `"false"` | Set to `"true"` for safe read-only simulation mode (logs decisions without mutating the machine or sending alerts). |
| `crons` | `["*/5 * * * *"]` | Cloudflare cron schedule (runs every 5 minutes, ~288 runs/day out of 100,000 free daily requests). |

---

## 🔒 Security & Best Practices

- **Zero Secrets in Git:** `.dev.vars` is excluded via `.gitignore`; production credentials live exclusively in Cloudflare's encrypted Secrets vault.
- **Least Privilege:** Uses a restricted Instabox API key without `machines:delete`.
- **No Public Endpoints:** `workers_dev = false` and `preview_urls = false` disable unused HTTP endpoints—this Worker runs strictly on its internal cron trigger.