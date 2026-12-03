#!/bin/bash
# Update DDING from GitHub and reinstall it for the current user.
# Run from anywhere; the new version loads after logging out and back in.
set -euo pipefail

cd "$(dirname "$0")/.."
git pull --ff-only
./scripts/local_install.sh
echo "DDING is updated. Log out and back in to load the new version."
