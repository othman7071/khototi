# QA Fixtures

Open-licence (OFL) fonts and generated test files live in git-ignored folders:
- `qa/fixtures/.cache/` — downloaded OFL fonts (never committed)
- `qa/fixtures/generated/` — corrupt fonts, edge-case paths, archives, and mini Telegram export

Run `node qa/fixtures/build-fixtures.js` (or `npm --prefix qa run build-fixtures`) to generate local edge-case fixtures. Pass `--with-ofl` to also download OFL font families for Q2/Q4 import tests.
