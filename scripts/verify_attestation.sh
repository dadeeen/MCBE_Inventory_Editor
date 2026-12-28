#!/usr/bin/env bash
# Verify this run's bundle directly, without waiting for GitHub's search index.
set -euo pipefail
bundle="${1:?Missing attestation bundle}"
shift
: "${1:?Missing release artifact}"

for artifact in "$@"; do
  gh attestation verify "$artifact" \
    --bundle "$bundle" \
    --repo "${GITHUB_REPOSITORY:?}" \
    --signer-workflow "$GITHUB_REPOSITORY/.github/workflows/ci.yml" \
    --source-ref "${GITHUB_REF:?}" \
    --source-digest "${GITHUB_SHA:?}" \
    --deny-self-hosted-runners
done
