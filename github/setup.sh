#!/usr/bin/env bash
# One-time GitHub setup for Sietch, run after `gh auth login` with the new account.
#  - commits as the account's private noreply address (your email stays hidden)
#  - creates the public repo sietch-mcp with description, topics, homepage, and pushes
#  - creates the profile repo <username>/<username> with the profile README
# Usage: bash github/setup.sh <new-username> [--private]
#   <new-username> must be the account gh is using: this stops it from running on a different account.
set -euo pipefail
cd "$(dirname "$0")/.."
WANT="${1:?usage: bash github/setup.sh <new-username> [--private]}"
VIS=--public; [[ "${2:-}" == "--private" ]] && VIS=--private

USER_LOGIN=$(gh api user --jq .login)
if [[ "${USER_LOGIN,,}" != "${WANT,,}" ]]; then
  echo "gh is signed in as '$USER_LOGIN', not '$WANT'. Run: gh auth login   (or: gh auth switch -u $WANT)" >&2
  exit 1
fi
USER_ID=$(gh api user --jq .id)
NOREPLY="${USER_ID}+${USER_LOGIN}@users.noreply.github.com"
NAME=$(gh api user --jq '.name // .login')
echo "GitHub account: $USER_LOGIN  (commits as $NOREPLY)"

git config user.name "$NAME"
git config user.email "$NOREPLY"
git branch -M main

# package.json: point at the repo
node -e '
const fs=require("fs"),u=process.argv[1];const p=JSON.parse(fs.readFileSync("package.json","utf8"));
p.repository={type:"git",url:`git+https://github.com/${u}/sietch-mcp.git`};p.bugs={url:`https://github.com/${u}/sietch-mcp/issues`};
fs.writeFileSync("package.json",JSON.stringify(p,null,2)+"\n");' "$USER_LOGIN"

# refuse to publish anything that looks like a secret
if git ls-files --others --cached --exclude-standard | grep -E '(^|/)\.env$|\.pem$|\.key$|(^|/)\.data/' ; then
  echo "refusing: a secret-looking file would be committed" >&2; exit 1
fi
if git ls-files --others --cached --exclude-standard -z | xargs -0 grep -lE 'kd_[A-Za-z0-9_-]{30,}' 2>/dev/null; then
  echo "refusing: a file above contains what looks like an API token" >&2; exit 1
fi

git add -A
git diff --cached --quiet || git commit -q -m "Sietch 0.1.0: a desktop that stays on for your AI agents" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"

if ! gh repo view "$USER_LOGIN/sietch-mcp" >/dev/null 2>&1; then
  gh repo create "$USER_LOGIN/sietch-mcp" $VIS \
    --description "A desktop that stays on for your AI agents, on your own machine. Driven over MCP, watched live, yours to take over." \
    --homepage "https://sietch.works" --source . --remote origin --push
else
  git remote get-url origin >/dev/null 2>&1 || git remote add origin "https://github.com/$USER_LOGIN/sietch-mcp.git"
  git push -u origin main
fi
gh repo edit "$USER_LOGIN/sietch-mcp" --enable-discussions --enable-wiki=false \
  --add-topic mcp --add-topic model-context-protocol --add-topic ai-agents --add-topic browser-automation \
  --add-topic claude --add-topic cursor --add-topic desktop --add-topic playwright --add-topic typescript
# private vulnerability reporting, as SECURITY.md promises
gh api -X PUT "repos/$USER_LOGIN/sietch-mcp/private-vulnerability-reporting" >/dev/null 2>&1 || true

# profile repo
tmp=$(mktemp -d)
sed "s/__USER__/$USER_LOGIN/g" github/profile/README.md > "$tmp/README.md"
if ! gh repo view "$USER_LOGIN/$USER_LOGIN" >/dev/null 2>&1; then
  gh repo create "$USER_LOGIN/$USER_LOGIN" --public --description "Profile" >/dev/null
fi
(
  cd "$tmp" && git init -q -b main && git config user.name "$NAME" && git config user.email "$NOREPLY" \
  && git add README.md && git commit -q -m "Profile" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" \
  && git push -q -f "https://github.com/$USER_LOGIN/$USER_LOGIN.git" main
)
rm -rf "$tmp"

gh api -X PATCH user -f bio="Building Sietch: a desktop that stays on for your AI agents, driven over MCP." -f blog="https://sietch.works" >/dev/null

echo
echo "Done:"
echo "  https://github.com/$USER_LOGIN/sietch-mcp"
echo "  https://github.com/$USER_LOGIN"
echo "Two things GitHub only lets you do in the browser:"
echo "  1. Profile picture: Settings → Public profile → upload github/avatar.png"
echo "  2. Repo preview image: sietch-mcp → Settings → Social preview → upload github/social-preview.png"
