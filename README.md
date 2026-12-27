# Campaign Decision Intelligence

An [OWOX Data Marts](https://www.owox.com/) plugin for e-commerce teams. It answers one question first:

> **What is the chance of hitting your goal if nothing changes?**

Then it says what to do about it: where to **exploit**, **explore**, **investigate** or **stop** ad spend, channel by channel, with the reason for each. It only gives advice. It has no access to ad accounts and cannot change a live campaign.

**Status:** pre-release. It is tested locally with invented data. It is not deployed yet and has not been run inside OWOX.

## What it does

- **Three strategies:** maximize revenue at a minimum ROAS or maximum CPA; maximize revenue in a fixed budget; reach a revenue target with the least spend.
- **Honest forecasts:** it replays its own method on your past data and stretches its range when that was too narrow. Without enough evidence it says so and shows no percentage.
- **Isolated decisions:** a failing ad set stops that ad set, not the channel around it.
- **Controlled testing:** an exploration pool, learning caps and small spend steps.
- **Hard limits:** daily, period and per-campaign limits override every recommendation.
- **Daily runs:** OWOX starts the forecast on a schedule and saves it for the team.
- **History:** every recommendation with its evidence and settings, plus who approved or overrode it.

## Data you need

One published Data Mart with a **date**, **revenue**, **ad spend** and a **channel** column. Campaign, ad set, ad and order count make the advice sharper. A percentage needs enough history: at least five past periods as long as the time that is left. About a year works well.

Optionally add a platform Data Mart, such as Meta's own reported purchases. It is compared with your revenue and never added to it.

## Run it locally

Needs Node 24.22 or later.

```sh
npm install
npm run dev
```

Open the address it prints and choose **Explore with invented demo data**.

```sh
npm run typecheck && npm test && npm run build
```

## Go live

The daily schedule needs a backend, so static hosting such as GitHub Pages is not enough. This repository deploys to Cloudflare Workers.

1. In the repository settings, under **Secrets and variables → Actions**, add the secret `CLOUDFLARE_API_TOKEN` and the variables `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_WORKERS_SUBDOMAIN`.
2. Run the **Deploy** workflow. Later pushes to `main` deploy by themselves.
3. Replace the placeholder `delivery.url` in `plugin.json` with the deployed address and push.
4. Create a GitHub release such as `v0.1.0`.
5. In OWOX, open **Plugins → Publish Plugin**, choose this repository and publish it for **Only me** first.
6. Open the plugin, finish **Setup**, then turn on **Daily run**.

Saving the shared setup needs edit access to the chosen Data Mart. Without it, you can still use your settings for one session.

If the repository is recreated, update `src/repository.ts`: `gh api repos/OWNER/NAME --jq .id`. Moving it to another owner keeps the id.

## How the forecast works

1. It projects revenue and spend from recent daily levels and the weekday pattern.
2. It repeats that projection on past dates and measures how wrong it was. Those errors set the width of the range.
3. The chance is the share of simulated outcomes that meet the goal **and** its limits.
4. Each channel, campaign and ad gets a probability that its true ROAS meets the target. Small samples lean on the results of the level above.

### Known limits

- It does not anticipate Black Friday, Cyber Week or other promotions. It lowers its confidence and warns around Black Friday and Cyber Week only.
- Without an order count, the evidence is weaker because it counts days instead.
- "With these changes" is an estimate that assumes added spend earns less than current spend. It is not a measured effect.
- ROAS depends on your attribution. The plugin does not measure incrementality.
- Amounts are in US dollars.

## Where things are

| Path | What it holds |
| --- | --- |
| `src/engine/` | Forecast, decisions and settings rules. No network or UI code. |
| `src/data/` | Reading Data Marts, saving results, demo data |
| `src/ui/`, `pages/` | The plugin page |
| `routes/owox.ts` | Backend for scheduled runs |
| `plugin.json` | What OWOX reads: permissions, collections, actions |
