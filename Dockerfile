# DHI base image path. Defaults to pulling Docker Hardened Images directly from
# dhi.io; CI or mirror setups override via --build-arg DHI_NODE=<registry>/<ns>/node
# (e.g. an org Docker Hub or JFrog mirror of DHI) so the base is sourced from wherever
# the org's Docker auth is wired, without editing this file. The :24-alpine-dev and
# :24-alpine tags are preserved across mirrors. (matches the DHI_PYTHON pattern in
# justadvancetechnology/citizen-automations.)
ARG DHI_NODE=dhi.io/node

# Build stage — DHI -dev variant ships node, npm, corepack, git and a shell
FROM ${DHI_NODE}:24-alpine-dev AS builder

# Corepack pins pnpm to the "packageManager" version in package.json (copied
# below), one source of truth instead of the unpinned `npm install -g pnpm`
# this replaced -- that resolved whatever npm's "latest" tag was at build
# time, and a build broke (frozen-lockfile install rejected pnpm's own
# @pnpm/exe.linux-arm64 binary as unverified against this lockfile) with no
# corresponding change to this repo's dependencies or lockfile.
RUN corepack enable

WORKDIR /app

# Copy workspace config and lockfile first for dependency caching
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY packages/web/package.json packages/web/
COPY packages/slack/package.json packages/slack/
COPY packages/linear/package.json packages/linear/

RUN pnpm install --frozen-lockfile

# Copy source and build
COPY tsconfig.base.json ./
COPY packages/ packages/

RUN pnpm build

# Re-resolve node_modules for production only, dropping devDependencies
# (typescript, vite, vitest, @types/*) before anything is copied into the
# runtime image. `pnpm prune --prod` is not workspace-aware here — it strips
# runtime deps (e.g. hono, ai) from the per-package node_modules along with
# the dev ones, so a full --prod reinstall against the frozen lockfile is
# used instead. Without this, build-only tooling ends up in the shipped
# image: TypeScript 7's native @typescript/typescript-linux-arm64 binary
# bundles its own Go runtime, and Trivy's gobinary scanner fails the build
# on CVEs in that embedded Go toolchain (e.g. golang.org/x/text) even though
# nothing at runtime uses tsc.
RUN rm -rf node_modules packages/*/node_modules && \
    pnpm install --prod --frozen-lockfile

# Production stage — DHI runtime variant is already nonroot (uid 1000 "node")
# and ships no npm or shell, so the manual user + apk upgrade + npm removal
# steps the bare node:alpine image needed are gone.
FROM ${DHI_NODE}:24-alpine AS runner

WORKDIR /app

# Copy built output and production deps
COPY --from=builder /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml ./
COPY --from=builder /app/packages/core/package.json packages/core/
COPY --from=builder /app/packages/core/dist packages/core/dist/
COPY --from=builder /app/packages/web/package.json packages/web/
COPY --from=builder /app/packages/web/dist packages/web/dist/
COPY --from=builder /app/packages/slack/package.json packages/slack/
COPY --from=builder /app/packages/slack/dist packages/slack/dist/
COPY --from=builder /app/packages/linear/package.json packages/linear/
COPY --from=builder /app/packages/linear/dist packages/linear/dist/
COPY --from=builder /app/node_modules node_modules/
COPY --from=builder /app/packages/core/node_modules packages/core/node_modules/
COPY --from=builder /app/packages/web/node_modules packages/web/node_modules/
COPY --from=builder /app/packages/slack/node_modules packages/slack/node_modules/
COPY --from=builder /app/packages/linear/node_modules packages/linear/node_modules/

# DHI runtime images set "node" as their default command; clear it so the
# CMD below runs exactly "node <script>" (matching the old bare-node image)
# regardless of the base default. Default: web adapter. Override via K8s command.
ENTRYPOINT []
CMD ["node", "packages/web/dist/index.js"]
