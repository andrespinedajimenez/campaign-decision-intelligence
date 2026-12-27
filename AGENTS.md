# Working on this repository

- This repository is public. Never commit customer data, Data Mart ids, account names, keys or `.env` files. Tests and demos use invented data only.
- The plugin is advisory. Do not add anything that writes to an ad platform.
- Never show a percentage when calibration fails; show why there is no number.
- Keep `src/engine/` free of network, storage and UI code. The page and the scheduled run must give the same answer.
- In `plugin.json`, collection declarations cannot be changed or removed after a release within a compatible version line. Add with care.
- Before a commit: `npm run typecheck && npm test && npm run build` on Node 24.22 or later.
