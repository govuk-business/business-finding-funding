# Find funding for your business as a container image. The same image runs on
# a laptop, on Heroku and, later, on Kubernetes. See "Run it in Docker" in
# README.md.
#
# Built in stages: the build stage compiles the TypeScript, and the final
# image holds only the compiled app, its production dependencies and the
# files it reads at run time.

# Stage: base image, shared by the other stages. Pinned to an exact version
# and digest. Dependabot keeps it up to date (see .github/dependabot.yml).
FROM node:26.15.0-alpine3.24@sha256:5ad993aa6dbdfde1ee44f2e9d3cfba127e9985815965d4269b7ade77b54a8392 AS base

WORKDIR /app

# Stage: compile the TypeScript
FROM base AS build

COPY package.json package-lock.json .npmrc ./

# .npmrc refuses any package's install script that "allowScripts" in
# package.json does not allow, as a defence against a compromised package,
# and checks the Node.js and npm versions.
RUN npm ci --no-audit --no-fund

COPY tsconfig.json tsconfig.build.json server.ts logger.ts ./
COPY server ./server
COPY data ./data

RUN npm run build \
  && npm prune --omit=dev --no-audit --no-fund

# Stage: the image that runs. Heroku calls it "web".
FROM base AS web

ARG BUILD_NUMBER
ARG GIT_REF
ARG GIT_BRANCH

# Every image must say what it was built from.
RUN test -n "$BUILD_NUMBER" || (echo "BUILD_NUMBER not set" && false)
RUN test -n "$GIT_REF" || (echo "GIT_REF not set" && false)
RUN test -n "$GIT_BRANCH" || (echo "GIT_BRANCH not set" && false)

ENV NODE_ENV=production \
    BUILD_NUMBER=${BUILD_NUMBER} \
    GIT_REF=${GIT_REF} \
    GIT_BRANCH=${GIT_BRANCH}

LABEL org.opencontainers.image.title="Find funding for your business" \
      org.opencontainers.image.source="https://github.com/govuk-business/business-finding-funding" \
      org.opencontainers.image.revision="${GIT_REF}" \
      org.opencontainers.image.licenses="MIT"

# The files belong to root, and the app runs as the unprivileged node user
# (1000), so it cannot change its own code.
COPY package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist

USER 1000

EXPOSE 3000

CMD ["node", "dist/server.js"]
