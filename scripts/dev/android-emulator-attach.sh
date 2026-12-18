#!/bin/bash
set -euo pipefail

# Attaches the running development container to the shared Android VM's emulator, on demand.
#
# Run from WSL, not inside the container. The emulator runs in the `android` VM on the Proxmox
# server, and WSL reaches it through the SSH tunnel that windows-build-tools' vm/remote.sh opens.
# That tunnel listens on WSL's loopback, which a container cannot reach, so this adds one more
# forward to it on the gateway address of the dev container's own Docker network. Nothing in
# compose.dev.yml changes. The emulator's adb key is streamed into the container for that adb server
# only. Nothing is written to the android-home volume, so the phone's pairing key and saved endpoint
# are never touched.
#
# Lifecycle: the forward closes with the tunnel, when the VM stops. The key copy lives in the
# container's /tmp and is removed when the container is. Re-running is safe.
#
# Caveat: adb reads ADB_VENDOR_KEYS when its server starts, so this restarts the in-container adb
# server. A phone connected over wireless debugging drops and must be reconnected with
# `npm run android:connect`.

# The tunnel's control socket, and the emulator's address on the server's private network, as
# vm/remote.sh in windows-build-tools defines them for the `android` VM.
tunnel_socket="${XDG_CACHE_HOME:-$HOME/.cache}/windows-build-tools/tunnel-android.sock"
tunnel_host="proxmox"
emulator_address="10.77.0.112:5555"
relay_port=5556
emulator_key_host="${HOME}/.local/share/android-vm/adb/adbkey"
key_in_container="/tmp/android-vm-adbkey"

# Prints the error and exits, so every failed precondition names the next step to take.
fail() {
    echo "android:emulator: $*" >&2
    exit 1
}

# An open tunnel means the VM is up; check it before touching the dev container.
if ! ssh -S "$tunnel_socket" -O check "$tunnel_host" >/dev/null 2>&1; then
    fail "the Android VM's tunnel is not open. Start the VM first (see the android-vm README), then re-run."
fi

[ -r "$emulator_key_host" ] || fail "the emulator adb key is missing or unreadable at $emulator_key_host."

# Find this checkout's dev container by its Compose labels, so worktrees each attach their own.
repo_root="$(git rev-parse --show-toplevel)"
node_container="$(docker ps -q \
    --filter label=com.docker.compose.service=node \
    --filter "label=com.docker.compose.project.working_dir=${repo_root}" | head -n1)"
[ -n "$node_container" ] || fail "no running development container for this checkout. Start it with npm run dev first."

# The gateway of the dev container's first network is WSL's own address there: the container can
# reach it, and the home network cannot.
gateway="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{println .Gateway}}{{end}}' "$node_container" | grep -m1 .)"
[ -n "$gateway" ] || fail "could not find the dev container's network gateway."
emulator_endpoint="${gateway}:${relay_port}"

# Add the forward to the open tunnel. One that already exists is cancelled first, so re-running never
# stacks them.
open_relay() {
    local forward="${emulator_endpoint}:${emulator_address}"
    ssh -S "$tunnel_socket" -O cancel -L "$forward" "$tunnel_host" >/dev/null 2>&1 || true
    ssh -S "$tunnel_socket" -O forward -L "$forward" "$tunnel_host" \
        || fail "could not listen on $emulator_endpoint for the dev container."
}

# Stream the key into the container's /tmp. Writing through `docker exec` keeps the file owned by
# the container user, so adb can read it without root; umask 077 keeps it private.
stage_key() {
    docker exec -i "$node_container" sh -c "umask 077 && cat > $key_in_container" < "$emulator_key_host"
}

# adb loads ADB_VENDOR_KEYS when its server starts, so restart the server with the variable set.
# The server then holds both the phone's key and the emulator's key.
connect_emulator() {
    # No running server is not an error here, and some adb versions exit nonzero for it.
    docker exec "$node_container" adb kill-server >/dev/null 2>&1 || true
    docker exec -e "ADB_VENDOR_KEYS=$key_in_container" "$node_container" adb connect "$emulator_endpoint"
}

# adb reports the device as `device` once auth completes; poll briefly for that state.
wait_for_device() {
    local attempt
    for attempt in 1 2 3 4 5 6 7 8; do
        if docker exec "$node_container" adb devices | grep -qE "^${emulator_endpoint}[[:space:]]+device\b"; then
            return 0
        fi
        sleep 1
    done
    return 1
}

open_relay
stage_key
connect_emulator

if wait_for_device; then
    echo "android:emulator: attached $emulator_endpoint. Target it with ANDROID_SERIAL=$emulator_endpoint when a phone is also connected."
    echo "android:emulator: a phone connected over wireless debugging was reset; reconnect it with npm run android:connect."
    exit 0
fi

docker exec "$node_container" adb devices >&2 || true
fail "$emulator_endpoint did not reach the device state. 'unauthorized' means the emulator key is not the one it trusts; 'offline' or missing means it is still booting or the network is not reachable."
