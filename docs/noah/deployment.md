# Deployment and updates

[Documentation](README.md) · [Installation](installation.md) · [Troubleshooting](troubleshooting.md)

## Current release model

Production combines a reviewed custom backend runtime with the built Next
frontend. The private integration repository records exact source IDs, image
digests, player inventory and rollback paths. Its source-player Dockerfile copies
frontend outputs into the validated prior runtime and checks auth parity.

The root Dockerfile builds the frontend and backend from this fork, including
the device-pairing, watch-party and native playback handlers. A fresh image
still needs a production parity review against the deployed overlay, persisted
database and service configuration before replacing the running container.

![Seerr frontend release and validated backend boundary](assets/deployment.svg)

<details>
<summary>Mermaid diagram definition</summary>

```mermaid
flowchart TD
    C[Reviewed source] --> T[Bridge tests and frontend build]
    T --> F[Next frontend outputs]
    R[Validated backend runtime] --> I[Coordinated image]
    F --> I
    I --> G[Compiled handler and auth gates]
    G --> P[Deploy with rollback backup]
    P --> V[Public fixture playback and profile checks]
    V -->|Failure| B[Restore previous image and routing]
```

</details>

## Container image publication

The `CI/CD` GitHub Actions workflow builds and starts the
`linux/amd64` image in isolation. On `main`, the container smoke job exports
the tested image as an artifact. Publication requires all four jobs to
succeed: bridge/build, Sonar coverage and quality gate, container smoke and
browser fixture. `SONAR_CI_ENABLED` must be `true` for publication.

The publisher checks the archive checksums, image ID, platform and commit
revision before loading and pushing the image to GitHub Container Registry.
The registry receives the image already tested by CI without a second build.
Only the publication job receives `packages: write` permission and only the
canonical repository's `main` runs may publish. Main runs are serialized and
the `latest` tag advances only when the published commit is still the tip of
`main`. A manual dispatch on `main` runs the same gates.

The package is `ghcr.io/noah13s/noah-seerr` with:

- `sha-<full commit SHA>` for a specific source revision.
- `latest` for the latest published current main revision.
- The registry digest printed in the workflow summary for exact deployment
  and rollback.

Pull a reviewed image using its digest from the workflow summary:

```sh
docker pull ghcr.io/noah13s/noah-seerr@sha256:<digest>
```

The job authenticates with `GITHUB_TOKEN`. If the package initially has private
visibility, grant the deployment account read access through GitHub Packages.
The package is linked to its source repository through the OCI source and
revision labels. See the [GHCR documentation](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry).

Publishing an image does not restart the live service. Keep the existing
configuration/media mounts and reverse proxy, use the audited deployment gates
below, and pin the selected digest in Compose. The optional
`NOAH_PAIRING_ORIGIN` runtime environment variable must match the browser origin
for device pairing. The existing party and pairing storage uses SQLite.

## Release requirements

1. Review source scope and obtain approval for version-control/release changes.
2. Pass `bridge-and-build`; verify compiled handlers when runtime files change.
3. Record image/source IDs and pair player bridge protocol versions.
4. Back up active routing/configuration and take a consistent database snapshot.
5. Validate anonymous rejection and actual non-admin browser/native identity,
   token reuse/revocation, profile switching and logout isolation.
6. Check catalog/API health, play/resume, seek, subtitles and old-client assets
   through the public host. Preserve user history during tests.

For a **Jellyfin Web-only** update, retain the Seerr image and do not restart it.
The integration helper switches the player alias and retains old chunks. It
waits for the expected manifest after Nginx's asynchronous reload.

## Upstream update policy

The reviewed upstream base is Seerr **v3.5.2**. GitHub may compare this fork
with upstream `develop`, which includes unreleased work. Choose a stable tag
deliberately and preserve its ancestry on a review branch.

For every update, first read the official release notes and compare the stable
tags, including security fixes, migrations, API changes, dependency/runtime
versions and features relevant to this installation. Record which improvements
are adopted automatically and which need separate work; do not update a version
label without updating its running code and dependencies. See the
[3.5.2 upgrade review](upgrade-3.5.2.md).

Review custom auth routes, history/rewatch, availability/deletion state, pairing,
cleanup and the source-player bridge. Run frontend and backend-specific gates;
do not infer backend correctness from `build:next`. Review lockfile, migrations,
service API changes and the native app's consumption of profile settings.

## Rollback

Restore the previous image and active routing from the release record, then
verify authenticated playback. For frontend-only failures, do not restore an
old database over new user activity. Database migrations need their own reviewed
recovery plan. Keep tokens, databases and operator runbooks out of this public repo.
