#!/usr/bin/env bash
run=$1; to=$2; mkdir -p "$to"
gh api "repos/storytree-ai/storytree/actions/runs/$run/artifacts?per_page=100" -q '.artifacts[].name' | while read -r name; do
  [ -d "$to/$name" ] || echo "$name"
done | xargs -P 6 -I{} gh run download "$run" --repo storytree-ai/storytree -n {} --dir "$to/{}"
ls "$to"
