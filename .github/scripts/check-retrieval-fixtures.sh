#!/usr/bin/env bash
# Check the index so ignored local inputs never have to be read, even on a maintainer's machine.
set -euo pipefail

cd fixtures/retrieval-eval
tracked=$(git ls-files -- .)
while IFS= read -r path; do
  case "$path" in
    pilot.json) ;; # The CLI pilot verifies these IDs against the synthetic home.
    README.md|summary.md|desktop-scale.md|pilot-results.json|pilot-candidates.md|pilot-markdown.md)
      if git grep --cached -qiE '[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}' -- "$path"; then
        echo "Session identifier in $path. See fixtures/retrieval-eval/README.md." >&2
        exit 1
      else
        # Only exit status 1 means that the search completed without matches.
        [[ $? == 1 ]] || exit 1
      fi
      ;;
    *)
      echo "Unexpected retrieval data. Only publish the synthetic pilot, methods and aggregates. See fixtures/retrieval-eval/README.md." >&2
      exit 1
      ;;
  esac
done <<< "$tracked"
