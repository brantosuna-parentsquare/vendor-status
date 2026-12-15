#!/usr/bin/env bash
# Checks vendors.json: valid JSON, required fields, unique keys, known types.
# Usage: scripts/check-vendors.sh [path/to/vendors.json]
# Prints one line per problem (as GitHub Actions errors) and exits 1 if there are any.
set -euo pipefail
FILE="${1:-vendors.json}"

if ! jq empty "$FILE" 2>/dev/null; then
  echo "::error file=$FILE::$FILE is not valid JSON. Check for a missing or extra comma."
  exit 1
fi

PROBLEMS=$(jq -r '
  def known_types: ["statuspage", "slack", "gcp", "aws"];
  def needs_api: ["slack", "gcp", "aws"];
  if type != "array" or length == 0 then "vendors.json must be a non-empty list"
  else
    (to_entries[] | .key as $i | .value as $v
      | ($v.name // $v.key // "entry \($i + 1)") as $id
      | if ($v | type) != "object" then "entry \($i + 1): must be an object"
        else
          (["name", "key", "type", "url"][] | select(($v[.] | type) != "string" or $v[.] == "")
            | "\($id): missing \"\(.)\""),
          (select(($v.key | type) == "string" and ($v.key | test("^[a-z0-9-]+$") | not))
            | "\($id): key must be lowercase letters, digits or dashes"),
          (select(($v.type | type) == "string" and ([$v.type] | inside(known_types) | not))
            | "\($id): unknown type \"\($v.type)\" (expected one of \(known_types | join(", ")))"),
          (select(([$v.type] | inside(needs_api)) and (($v.api | type) != "string" or ($v.api | startswith("https://") | not)))
            | "\($id): type \"\($v.type)\" needs an \"api\" URL starting with https://"),
          (select(($v.url | type) == "string" and ($v.url | startswith("https://") | not))
            | "\($id): url must start with https://"),
          (select($v.proxy != null and (($v.proxy | type) != "string" or ($v.proxy | startswith("https://") | not)))
            | "\($id): proxy must be a URL starting with https://"),
          (select($v.regions != null and (($v.regions | type) != "array" or any($v.regions[]; type != "string")))
            | "\($id): regions must be a list of region codes"),
          (select($v.components != null and ($v.components | type) != "boolean")
            | "\($id): components must be true or false"),
          (select($v.all_regions != null and ($v.all_regions | type) != "boolean")
            | "\($id): all_regions must be true or false")
        end),
    ([.[] | objects | .key | strings] | group_by(.)[] | select(length > 1)
      | "duplicate key \"\(.[0])\" (\(length) entries)")
  end
' "$FILE")

if [ -n "$PROBLEMS" ]; then
  while IFS= read -r line; do echo "::error file=$FILE::$line"; done <<< "$PROBLEMS"
  exit 1
fi
echo "$FILE: $(jq length "$FILE") vendors, all OK"
