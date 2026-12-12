#!/usr/bin/env bash
# Creates the standard macOS account used only for Mac App Store screenshots ("Persistent Demo",
# short name persistentdemo) and the shared folder its captures are saved to. The account keeps
# the maintainer's own menu bar, wallpaper and data out of the listing images, as the win11 VM
# does for the Microsoft Store (store-assets/README.md, "Mac App Store").
#
# Usage, once, from an administrator account:  sudo scripts/dev/mac-demo-account.sh
# sysadminctl asks for the new account's password itself; nothing is stored or printed here.
# Then log in to the account once to finish macOS's setup screens (skip the Apple Account).
set -euo pipefail

if [[ "$(uname)" != Darwin || "$(id -u)" -ne 0 ]]; then
    echo "mac-demo-account: run on macOS with sudo." >&2
    exit 1
fi

user=persistentdemo
if id "$user" >/dev/null 2>&1; then
    echo "The $user account already exists."
else
    echo "Choose a password for the Persistent Demo account:"
    sysadminctl -addUser "$user" -fullName "Persistent Demo" -password -
    id "$user" >/dev/null
    echo "Created the standard account $user (Persistent Demo)."
fi

# Sticky and world-writable, like /Users/Shared itself: both accounts write here, neither can
# delete the other's files.
install -d -m 1777 /Users/Shared/persistent-shots
echo "Captures folder: /Users/Shared/persistent-shots"
