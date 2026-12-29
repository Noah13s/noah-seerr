# Noah Seerr test gates

Run the checks in the developing checkout with Node 22.19 and the pinned pnpm.

```sh
corepack enable
pnpm install --frozen-lockfile
pnpm test:local
```

`pnpm test:local` runs both typechecks, the player bridge and native session
contracts, test-runner checks, and the complete server suite. Use
`pnpm test:coverage` when reviewing coverage.

For UI or container changes, run the relevant fixture locally:

```sh
pnpm build:server
node -e "require('./dist/lib/native-playback-session.cjs')"
pnpm build:next
# Terminal 1, loopback only:
node scripts/browser-fixture.cjs
# Terminal 2:
pnpm exec cypress run --config-file cypress.fixture.config.ts --browser electron
```

For the container startup check, build the root Dockerfile and run the image
with `--network none`. Copy `scripts/check-runtime-image.mjs` into the
container and run it with `node`. Use a disposable container and configuration.

GitHub Actions builds and publishes the main image to GHCR. Test and coverage
results stay local unless you submit a separate Sonar analysis.

## Isolation and meaningful failures

`pnpm test` sets `NODE_ENV=test`, uses in-memory SQLite and blocks external
HTTP/HTTPS. The entrypoint now returns nonzero for failed child tests. Its
metatest runs the actual entrypoint with an intentionally failing temporary
test and verifies that exit code. Do not use `ALLOW_NETWORK` for CI fixtures.

`server/test/mediaPipeline.test.ts` composes the actual mounted API, Express
sessions, SQLite, ORM subscribers, real Arr HTTP client and scanner against a
loopback fake download service. It checks import/availability, service outage,
approved-deletion state followed by a different user's request, and profile/admin
boundaries. It does not download a torrent or delete a library file.

Browser fixtures test actual SSR plus client rendering at phone and desktop
widths. They test planned list/filter preservation, future metadata, anime opt
out, session ownership and anonymous redirection. They intentionally replace
the backend API, which is covered separately above. The inherited recorded
Cypress configuration is retained for upstream work; it is not the fork's gate.

The full gate exposed missing `WatchHistory`/`CleanupReview` entity and route
registrations and an unbundled native session helper. These are restored in
source so tests cannot pass against a backend that silently omits maintained
features. `showAnime` already has migrations; its missing ORM field is restored.

Disposable patched Jellyfin, storage-pressure and Android emulator tests belong
to the private Noah Stream integration repository. These jobs use generated
media and test credentials. They do not establish physical TV/Cast/Safari,
GPU tone mapping or long-run stability.

### Coverage-gate regressions

`server/job/schedule.test.ts` registers the real scheduled-job callbacks against
an in-memory scheduler and isolated scanner methods. It verifies media-server
routing, configured cron values, cancellation, download/cache maintenance and
recovery after a rejected scan. It starts no real timers or network requests.

`server/test/**` and `scripts/check-runtime-image.mjs` are test runners/fixtures,
not application code. Sonar classifies them as tests; production schedulers and
other application source remain in coverage analysis. Do not lower the gate or
move the new-code baseline to hide uncovered production paths.
