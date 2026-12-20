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
On native Windows, use PowerShell or Command Prompt with `.cmd` launchers or the documented
direct Node.js commands. Run pnpm in the same environment as Node.js and install dependencies
separately for each operating system.

New projects default to passwords off and LAN hosting on. Use the creation form in
`./start-squillpad.sh` (or `start-squillpad.cmd` on Windows) to choose both settings, or pass
`--passwords` and `--no-lan-hosting` to `node scripts/create-new-project.mjs` to require profile
passwords and bind only to loopback.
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

From a checkout with installed dependencies, run `node apps/server/scripts/check-launcher.mjs`
to build through the creation command, launch an actual temporary notebook, save a Markdown
page, interrupt and reopen the host, relocate and re-register the notebook, and stop gracefully.
It creates a uniquely named disposable registration and notebook and removes them afterward.

The [verification workflow](.github/workflows/verify.yml) runs these checks, the workspace build,
lint, typecheck and unit suites, and focused Chromium workflows on Windows, Linux and macOS. It
uses Node.js 24.20.0 and the pinned pnpm version.

### Native Windows verification status

Windows 11 26H2 x64 (build 26300), Node.js 24.22.3, Git for Windows 2.56.0.windows.4,
and local NTFS have been used for storage recovery, authentication, Git snapshot round trips,
native launcher-wrapper fixtures, and LAN collaboration. Native Chrome 159.0.8154.112 was used
for concurrent editing and reconnect, mouse and emulated touch drawing, keyboard shortcuts,
and file import/export at FHD, QHD and UWQHD. The native host ran compiled artifacts built on
WSL, and the Windows launcher fixtures used a disposable stand-in runtime. On WSL 2 with
Node.js 24.20.0, pnpm 11.25.0 and ext4, the real launcher smoke test passed. A closed notebook
was copied from WSL to NTFS, modified by native Windows Node.js and reopened in WSL with its
Markdown content and object identity preserved. Native Windows directory selection and cancellation,
and WSL directory selection through the Windows folder dialog, were also exercised. A fresh native
Windows dependency installation and full launcher smoke test are still pending, as is native macOS
verification. Physical touch and pen and the OS clipboard have not been exercised.

Lint covers the maintained sources and scripts; generated output and locally excluded folders such
as `private/` and `showcase/` are ignored.

The end-to-end command builds the application and runs the Playwright workflows. Install Chromium
once if that workflow needs it:

```sh
pnpm --filter @squillpad/web exec playwright install chromium
```

Use `pnpm format` to apply the repository's Prettier formatting.
