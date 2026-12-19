# Contributing to SquillPad

Bug reports and pull requests are welcome, but SquillPad is primarily a personal project rather
than an actively maintained community project. Responses, reviews, merges, fixes, and releases are
not guaranteed. If you are planning substantial independent development, maintaining it as a fork
may be the most practical option.

## Local setup

The repository uses a pnpm workspace. Use Node.js 22.12 or newer and pnpm 11. Node.js 24.20.0
is recommended, and the repository declares pnpm 11.25.0 in `package.json`.

```sh
pnpm install
pnpm dev
```

`pnpm dev` builds the shared packages and starts the browser client and host together. For the
production-style application launch, see [README.md](README.md#run-the-application).

New projects default to passwords off and LAN hosting on. Use the creation form in
`./start-squillpad.sh` to choose both settings, or pass `--passwords` and `--no-lan-hosting` to
`./scripts/create-new-project.sh` to require profile passwords and bind only to loopback.
The opposite flags are `--no-passwords` and `--lan-hosting`. The script prompts for omitted access
choices in a terminal and uses the defaults with noninteractive input.

## Checks

Add or update focused tests beside changed behavior when practical. The repository provides these
checks:

```sh
pnpm check
pnpm test:e2e
```

`pnpm check` builds the shared packages once, then runs ESLint, type checking, package boundary
checks, the project-manager script tests, and the package unit tests.
Each part is also available on its own, and builds the shared packages first:

```sh
pnpm lint
pnpm typecheck
pnpm test
```

After a shared build, `pnpm check:lint`, `pnpm check:types`, and `pnpm check:test` rerun one part
without rebuilding. `pnpm test:scripts` runs the launcher, project manager, and network host
script tests with temporary fixtures. The launcher helper tests require only Node.js, while the
project manager tests run portable Node fixtures and exercise the platform's generated launcher
wrapper. Run `node --test scripts/launcher.test.mjs` to check the portable launcher helpers
independently, or `pnpm --filter @squillpad/server test startup.test.ts` for host startup and
shutdown checks against disposable notebooks.

After `pnpm run build:shared`, run `node apps/server/scripts/check-storage.mjs` on each host.
Use a private local temporary directory on the filesystem under test (NTFS on Windows).
The check interrupts child processes during a page save and move, reopens a disposable
notebook, checks file notifications, and verifies account and profile persistence.
The Windows permission test in `packages/storage/src/index.test.ts` uses `icacls.exe`
on its temporary runtime directory.

Lint covers the maintained sources and scripts; generated output and locally excluded folders such
as `private/` and `showcase/` are ignored.

The end-to-end command builds the application and runs the Playwright workflows. Install Chromium
once if that workflow needs it:

```sh
pnpm --filter @squillpad/web exec playwright install chromium
```

Use `pnpm format` to apply the repository's Prettier formatting.
