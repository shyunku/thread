#!/bin/sh
# Publish a locally built TUF repository (repo-N) through RMS's verify + publish code (#68).
# Signing stays on the signing PC. The server receives public files only, and RMS publishes them
# only if they pass the same verification as the admin web upload, against what is published now.
#
# Usage (from the repository root, after verifyUpdateRepository.cjs passed for repo-N):
#   sh scripts/tuf-publish.sh <ssh-host> <repo-N directory> [--dry-run]
#   THREAD_SERVER_DIR  server repository path relative to the SSH home (default: workspace/thread)
#
# 1. Upload metadata/ and targets/releases.json to <server repo>/.local/tuf-upload/repo-N.
# 2. Ask RMS which release files it does not have yet (publishTuf.js --list-missing); this already
#    checks signatures, versions and the root chain against the published repository. If it refuses,
#    step 4 runs right away: it refuses for the same reason and records the attempt in the publish
#    history of the admin web (--list-missing and --dry-run record nothing).
# 3. Upload only those installers.
# 4. Run publishTuf.js in a one-off RMS container (docker compose run) that sees the upload read-only.
#    It copies the files next to the published repository, verifies that copy, and moves the files
#    in publish order with timestamp.json last. Any failure leaves the published repository as it was.
# 5. Remove the upload folder (kept after --dry-run or a failure, for a retry).
set -eu

usage() {
  echo "Usage: sh scripts/tuf-publish.sh <ssh-host> <repo-N directory> [--dry-run]" >&2
  exit 2
}
[ $# -ge 2 ] && [ $# -le 3 ] || usage
HOST=$1
REPO=${2%/}
MODE=${3:-}
[ -z "$MODE" ] || [ "$MODE" = "--dry-run" ] || usage
case "$REPO" in
  [A-Za-z]:*) echo "Use a relative or /e/... path: scp reads \"$REPO\" as a host name." >&2; exit 2 ;;
esac
if [ ! -f "$REPO/READY" ] || [ ! -d "$REPO/metadata" ] || [ ! -f "$REPO/targets/releases.json" ]; then
  echo "Not a built repository (READY, metadata/, targets/releases.json): $REPO" >&2
  exit 1
fi
NAME=$(basename "$REPO")
case "$NAME" in
  *[!A-Za-z0-9._-]*) echo "Unsafe repository folder name: $NAME" >&2; exit 1 ;;
esac
SERVER_DIR=${THREAD_SERVER_DIR:-workspace/thread}
UPLOAD=.local/tuf-upload/$NAME
# $PWD is expanded on the server, after cd.
CLI="cd ~/$SERVER_DIR && docker compose run --rm --no-deps -T -v \"\$PWD/$UPLOAD:/input:ro\" rms node scripts/publishTuf.js"

echo "Uploading metadata to $HOST:$SERVER_DIR/$UPLOAD" >&2
ssh "$HOST" "rm -rf ~/$SERVER_DIR/$UPLOAD && mkdir -p ~/$SERVER_DIR/$UPLOAD/targets"
scp -q -r "$REPO/metadata" "$HOST:$SERVER_DIR/$UPLOAD/"
scp -q "$REPO/targets/releases.json" "$HOST:$SERVER_DIR/$UPLOAD/targets/"

MISSING=$(ssh "$HOST" "$CLI --list-missing /input") || {
  STATUS=$?
  # 1 is a refusal by publishTuf.js; ssh itself fails with 255.
  { [ "$STATUS" -eq 1 ] && [ -z "$MODE" ]; } || exit "$STATUS"
  MISSING=
}
for TARGET in $MISSING; do
  case "$TARGET" in
    targets/*) ;;
    *) echo "Unexpected path from RMS: $TARGET" >&2; exit 1 ;;
  esac
  echo "Uploading $TARGET" >&2
  ssh "$HOST" "mkdir -p ~/$SERVER_DIR/$UPLOAD/$(dirname "$TARGET")"
  scp -q "$REPO/$TARGET" "$HOST:$SERVER_DIR/$UPLOAD/$TARGET"
done

ssh "$HOST" "$CLI $MODE /input"
if [ "$MODE" = "--dry-run" ]; then
  echo "Dry run: nothing was published. The upload stays in $SERVER_DIR/$UPLOAD." >&2
else
  ssh "$HOST" "rm -rf ~/$SERVER_DIR/$UPLOAD"
  echo "Next: node apps/desktop/scripts/verifyPublishedRepository.cjs https://rms.threadapp.kr/tuf $REPO" >&2
fi
