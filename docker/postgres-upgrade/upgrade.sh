#!/bin/sh
# Moves the cluster of the major version before onto the one this image runs
# (opengewerk#1197), in the container of the service postgres-upgrade: the
# image of the database, with the programs of the version before under
# /opt/previous and the volume of the database under /var/lib/postgresql.
#
# The images from PostgreSQL 18 on keep a cluster per major version beside
# each other, /var/lib/postgresql/<version>/docker. A newer image that finds
# only the cluster of an older version does not start at all; this moves the
# data over first, with pg_upgrade in its copy mode. The cluster before stays
# as it was: it is the way back, with the image before, until it is removed by
# hand (docs/betrieb.md).
#
# Ends with 0 when there is nothing to move or the move went through, with 75
# when another move holds the volume, and with 1 and a sentence on what
# happened otherwise; then nothing of the new cluster
# is left but the log of pg_upgrade. Prints no value of the database.
set -eu

say() {
  printf 'Datenbank: %s\n' "$*"
}

fail() {
  printf 'Datenbank: %s\n' "$*" >&2
  exit 1
}

new_major=${PG_MAJOR:?PG_MAJOR fehlt im Abbild}
root=/var/lib/postgresql
new=$root/$new_major/docker
# Set up beside it and put in place only once it went through: a move broken
# off leaves no cluster of the new version that the next start would take for
# a whole one.
work=$root/$new_major/upgrading
kept_log=$root/$new_major/pg_upgrade_output.d.failed
previous=/opt/previous

# One move at a time on a volume: two starts at once would otherwise share the
# folder of the new cluster and the old cluster with it. The lock goes with the
# process, also when it is killed, so none is left behind. A move kept out
# ends with a code of its own: start.sh then leaves the database alone, which
# the other move has stopped.
exec 9> "$root/.upgrade.lock"
if ! flock -n 9; then
  printf 'Datenbank: %s\n' "Auf diesem Volume zieht gerade ein anderer Lauf die Datenbank um. Dieser ändert nichts; ist der andere durch, startet sh docker/start.sh wie sonst." >&2
  exit 75
fi

if [ -f "$new/PG_VERSION" ]; then
  say "Der Cluster von PostgreSQL $new_major ist da, umzuziehen ist nichts."
  exit 0
fi

# The newest cluster of an older version, if there is one.
old_major=''
for directory in "$root"/*/docker; do
  [ -f "$directory/PG_VERSION" ] || continue
  major=$(basename "$(dirname "$directory")")
  case "$major" in
    '' | *[!0-9]*) continue ;;
  esac
  if [ "$major" -lt "$new_major" ] && { [ -z "$old_major" ] || [ "$major" -gt "$old_major" ]; }; then
    old_major=$major
  fi
done

if [ -z "$old_major" ]; then
  say "Kein Cluster einer früheren Fassung, PostgreSQL $new_major richtet einen neuen ein."
  exit 0
fi

old=$root/$old_major/docker

# The programs of the version before, run once: a volume filled from an older
# package, on another base, fails here and not halfway through. pg_ctl needs
# little more than the C library; the server itself loads ICU, OpenSSL and the
# rest, so it is run as well.
previous_major=$("$previous/bin/pg_ctl" --version 2>/dev/null | sed -n 's/^pg_ctl (PostgreSQL) \([0-9]*\).*/\1/p') || previous_major=''
server_major=$("$previous/bin/postgres" --version 2>/dev/null | sed -n 's/^postgres (PostgreSQL) \([0-9]*\).*/\1/p') || server_major=''
if [ "$previous_major" != "$old_major" ] || [ "$server_major" != "$old_major" ]; then
  fail "Die Programme von PostgreSQL $old_major unter $previous fehlen oder laufen nicht (pg_ctl meldet ${previous_major:-keine Fassung}, der Server ${server_major:-keine Fassung}). Umgezogen ist nichts. Stammen sie aus einem älteren Paket, hilft es, das Volume mit den Programmen zu entfernen (docs/betrieb.md)."
fi

say "Der Cluster von PostgreSQL $old_major wird auf $new_major umgezogen. Der alte bleibt unverändert unter $old liegen."

# A move broken off before leaves its half here. It goes before the room is
# measured, or the half would count against the room for the next try.
rm -rf "$work"

# Room for a copy of the old cluster, with a tenth to spare.
needed=$(du -sk "$old" | cut -f1)
available=$(df -Pk "$root" | awk 'NR == 2 { print $4 }')
if [ "$available" -lt $((needed + needed / 10)) ]; then
  fail "Für den Umzug fehlt Platz: der Cluster braucht rund $((needed / 1024)) MB ein zweites Mal und ein Zehntel davon als Reserve, zusammen $(((needed + needed / 10) / 1024)) MB, frei sind $((available / 1024)) MB. Umgezogen ist nichts."
fi

# A cluster the server before did not shut down cleanly, after a hard stop
# or a move broken off while pg_upgrade had it running, is brought to a clean
# end first, the way its own image would on its next start: started once
# without TCP and stopped again. Nothing else runs on this volume now: start.sh
# stopped the database and found no other container on its data before, and
# the lock keeps a second move out. Recovery after a crash can take long, so the
# wait is an hour rather than the minute pg_ctl gives by default.
state=$("$previous/bin/pg_controldata" "$old" | sed -n 's/^Database cluster state:[[:space:]]*//p')
if [ "$state" != 'shut down' ] || [ -f "$old/postmaster.pid" ]; then
  say "Der Cluster von PostgreSQL $old_major wurde nicht sauber beendet ($state); er wird einmal gestartet und wieder angehalten."
  rm -f "$old/postmaster.pid"
  "$previous/bin/pg_ctl" --pgdata "$old" --wait --timeout 3600 --silent \
    --options "-c listen_addresses='' -c unix_socket_directories=/var/run/postgresql" start > /dev/null ||
    fail "Der Cluster von PostgreSQL $old_major ließ sich nicht starten, um ihn sauber zu beenden. Umgezogen ist nichts."
  "$previous/bin/pg_ctl" --pgdata "$old" --wait --timeout 3600 --silent --mode fast stop > /dev/null ||
    fail "Der Cluster von PostgreSQL $old_major ließ sich nicht wieder anhalten. Umgezogen ist nichts."
fi

mkdir -p "$work"
chmod 700 "$work"

# What is left of a move that failed: the log of pg_upgrade, kept beside the
# clusters, and nothing of the new cluster.
give_up() {
  rm -rf "$kept_log"
  if [ -d "$work/pg_upgrade_output.d" ]; then
    mv "$work/pg_upgrade_output.d" "$kept_log"
  fi
  rm -rf "$work"
  fail "$1"
}

# The new cluster as the entrypoint of the image would set it up: the same
# superuser as the old one, and with data checksums when the old one has them
# (pg_upgrade checks both). Encoding and locale of the old one pg_upgrade takes
# over itself, since PostgreSQL 16.
checksums=$("$previous/bin/pg_controldata" "$old" | sed -n 's/^Data page checksum version:[[:space:]]*//p')
if [ "${checksums:-0}" = 0 ]; then
  checksum_flag=--no-data-checksums
else
  checksum_flag=--data-checksums
fi
initdb --pgdata "$work" --username postgres --encoding UTF8 "$checksum_flag" > /dev/null ||
  give_up "Der neue Cluster ließ sich nicht anlegen. Der Cluster von $old_major bleibt unverändert."

# pg_upgrade writes its logs into the new cluster and wants a writable folder
# to stand in; /tmp is a tmpfs of the service.
cd /tmp
pg_upgrade \
  --old-bindir "$previous/bin" \
  --new-bindir /usr/local/bin \
  --old-datadir "$old" \
  --new-datadir "$work" \
  --socketdir /var/run/postgresql \
  --username postgres \
  --copy ||
  give_up "pg_upgrade ist gescheitert, der Grund steht darüber und unter $kept_log. Der Cluster von $old_major bleibt unverändert."

# Who may connect and how, and what was set with ALTER SYSTEM, come from the
# old cluster, as they were.
for file in pg_hba.conf pg_ident.conf postgresql.auto.conf; do
  if [ -f "$old/$file" ]; then
    cp "$old/$file" "$work/$file"
  fi
done

# The image of the new version makes its folder before it gives up on the
# volume of an older one, so after a start of it there is an empty one; mv
# would put the cluster inside it. One with anything in it is not touched.
if [ -d "$new" ]; then
  rmdir "$new" 2>/dev/null ||
    give_up "Unter $new liegt etwas, aber kein ganzer Cluster. Der Cluster von $old_major bleibt unverändert; was dort liegt, sieht sich besser jemand an, bevor es entfernt wird."
fi

# What the old cluster looked like once moved. start.sh compares it on every
# later start: a cluster before that ran again since, on the way back, holds
# what the moved one lacks.
printf '%s %s\n' "$old_major" "$(cksum < "$old/global/pg_control")" > "$root/$new_major/moved-from"

mv "$work" "$new"
rm -rf "$kept_log"
say "Der Cluster ist auf PostgreSQL $new_major umgezogen."
