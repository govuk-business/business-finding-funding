#!/usr/bin/env bash
#
# Deploys the current commit to Heroku as a container image, using Heroku's
# container registry and Platform API:
#
#   1. builds the web image from the Dockerfile, for x86_64, which is the only
#      kind Heroku runs
#   2. pushes it to Heroku's container registry
#   3. releases it
#   4. checks the new release starts, stays up, and answers /health with the
#      commit that was deployed
#
# If the new release fails the checks in step 4, the app is rolled back to
# the release that was live before.
#
# Needs:
#   HEROKU_API_KEY   an API key allowed to deploy the app
#   HEROKU_APP_NAME  the Heroku app to deploy to
#   BUILD_NUMBER     the build number, shown at /health and /info
#   GIT_BRANCH       the branch, shown at /info
#
# When run by GitHub Actions, it gives the address of the website as the
# step's "url" output.
#
# Uses git, docker with buildx, curl and jq, which are all on GitHub's
# Ubuntu runners.

set -euo pipefail

: "${HEROKU_API_KEY:?HEROKU_API_KEY is not set}"
: "${HEROKU_APP_NAME:?HEROKU_APP_NAME is not set}"
: "${BUILD_NUMBER:?BUILD_NUMBER is not set}"
: "${GIT_BRANCH:?GIT_BRANCH is not set}"
api="${HEROKU_API_URL:-https://api.heroku.com}"
app_api="$api/apps/$HEROKU_APP_NAME"
registry="registry.heroku.com"

# Heroku stops a web dyno that has not started serving within 60 seconds.
boot_timeout_seconds=60

fail() {
  echo "::error::$1"
  exit 1
}

heroku_api() {
  curl --fail-with-body --silent --show-error \
    --header "Accept: application/vnd.heroku+json; version=3" \
    --header "Authorization: Bearer $HEROKU_API_KEY" \
    "$@"
}

# Puts the release that was live before this deploy back. Only used once the
# new release exists: a failed build never replaces the live release.
#
# A rollback also puts back that release's settings. So if anyone has made a
# later release since this deploy's, for example by changing a setting, the
# rollback is not done, because it would undo their change.
roll_back() {
  if [ -z "$previous_release" ]; then
    echo "::warning::There is no earlier release to roll back to."
    return 0
  fi
  local latest
  latest="$(heroku_api --header "Range: version ..; order=desc,max=1" "$app_api/releases" | jq -c 'first')"
  if [ "$(jq -r '.version' <<<"$latest")" != "$release_version" ]; then
    echo "::warning::Not rolled back: release v$(jq -r '.version' <<<"$latest") (\"$(jq -r '.description' <<<"$latest")\") was made after this deploy's release v$release_version, and a rollback would undo it. Check the app, and roll back by hand if needed: heroku releases -a $HEROKU_APP_NAME"
    return 0
  fi
  echo "Rolling back to release $previous_release"
  heroku_api --request POST --header "Content-Type: application/json" \
    --data "$(jq -n --arg release "$previous_release" '{release: $release}')" \
    "$app_api/releases" >/dev/null ||
    echo "::warning::The rollback failed. Roll back by hand with: heroku rollback -a $HEROKU_APP_NAME"
}

fail_and_roll_back() {
  roll_back
  fail "$1"
}

GIT_REF="$(git rev-parse HEAD)"
work="$(mktemp -d)"
builder="heroku-deploy-$$"

clean_up() {
  docker buildx rm "$builder" >/dev/null 2>&1 || true
  docker logout "$registry" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap clean_up EXIT

app="$(heroku_api "$app_api")"
web_url="$(jq -r '.web_url' <<<"$app")"
web_url="${web_url%/}"
[ -z "${GITHUB_OUTPUT:-}" ] || echo "url=$web_url" >> "$GITHUB_OUTPUT"

stack="$(jq -r '.build_stack.name' <<<"$app")"
[ "$stack" = container ] ||
  fail "The Heroku app $HEROKU_APP_NAME uses the $stack stack, so it cannot run container images. Change it once with: heroku stack:set container -a $HEROKU_APP_NAME"

# The release that is live now, so a bad deploy can be undone, and the version
# of the newest release, so the new one can be told apart from it. They are not
# always the same: a release that failed is newer than the live one.
releases="$(heroku_api --header "Range: version ..; order=desc,max=10" "$app_api/releases")"
previous_release="$(jq -r '[.[] | select(.current)] | first | .id // empty' <<<"$releases")"
newest_version="$(jq -r 'first | .version // 0' <<<"$releases")"

echo "Logging in to Heroku's container registry"
printf '%s' "$HEROKU_API_KEY" | docker login "$registry" --username _ --password-stdin >/dev/null

# Heroku takes a single image in Docker's own format, so the build adds no
# build records to it and does not use the newer OCI format. That needs
# buildx's container builder, which only this script uses.
docker buildx create --name "$builder" --driver docker-container --bootstrap >/dev/null

echo "::group::Building and pushing the image"
docker buildx build --builder "$builder" \
  --platform linux/amd64 \
  --target web \
  --build-arg "BUILD_NUMBER=$BUILD_NUMBER" \
  --build-arg "GIT_REF=$GIT_REF" \
  --build-arg "GIT_BRANCH=$GIT_BRANCH" \
  --provenance=false --sbom=false \
  --output "type=registry,name=$registry/$HEROKU_APP_NAME/web,oci-mediatypes=false" \
  --metadata-file "$work/web.json" \
  .
echo "::endgroup::"

# The identifier of the image that was pushed, which is what Heroku is told
# to release.
image="$(jq -r '."containerimage.config.digest" // empty' "$work/web.json")"
[[ "$image" == sha256:* ]] || fail "Could not read the identifier of the image that was pushed"

echo "Releasing $GIT_REF"
curl --fail-with-body --silent --show-error --request PATCH \
  --header "Accept: application/vnd.heroku+json; version=3.docker-releases" \
  --header "Authorization: Bearer $HEROKU_API_KEY" \
  --header "Content-Type: application/json" \
  --data "$(jq -n --arg image "$image" '{updates: [{type: "web", docker_image: $image}]}')" \
  "$app_api/formation" >/dev/null

# Prints the newest release, if it was made by this deploy.
new_release() {
  heroku_api --header "Range: version ..; order=desc,max=1" "$app_api/releases" |
    jq -c --argjson newest "$newest_version" 'first | select(.version > $newest)'
}

release=""
for _ in $(seq 1 6); do
  release="$(new_release)"
  [ -n "$release" ] && break
  sleep 5
done
[ -n "$release" ] || fail "Heroku did not create a new release."
release_version="$(jq -r '.version' <<<"$release")"
echo "Release v$release_version created. Waiting for it to start."

# Prints how many web dynos are on the new release, or a later one, in the
# given state. A later release is one made during the deploy, for example by
# changing a setting, which runs the same image with the new setting. The
# check of /health below still makes sure the image is this deploy's.
count_web_dynos() {
  heroku_api "$app_api/dynos" | jq --argjson version "$release_version" --arg state "$1" \
    '[.[] | select(.type == "web" and .release.version >= $version)] | map(select(.state == $state)) | length'
}

started=false
for _ in $(seq 1 18); do
  if [ "$(count_web_dynos up)" -gt 0 ]; then
    started=true
    break
  fi
  sleep 10
done
[ "$started" = true ] || fail_and_roll_back "The new release did not start within 3 minutes."

# A web dyno that never starts serving is stopped after the boot timeout,
# so check it is still up once that has passed.
sleep "$boot_timeout_seconds"
[ "$(count_web_dynos crashed)" -eq 0 ] || fail_and_roll_back "The new release crashed after starting. Check the Heroku logs."
[ "$(count_web_dynos up)" -gt 0 ] || fail_and_roll_back "The new release is not running. Check the Heroku logs."

# A running dyno does not prove the website answers requests, or that the
# answer comes from the new release, so ask for /health.
healthy=false
for _ in $(seq 1 6); do
  if curl --fail --silent --max-time 10 "$web_url/health" |
    jq -e --arg ref "$GIT_REF" '.status == "UP" and .build.gitRef == $ref' >/dev/null 2>&1; then
    healthy=true
    break
  fi
  sleep 5
done
[ "$healthy" = true ] ||
  fail_and_roll_back "The new release is running, but $web_url/health did not return status UP with commit $GIT_REF."

echo "Deployed $GIT_REF to $HEROKU_APP_NAME"
