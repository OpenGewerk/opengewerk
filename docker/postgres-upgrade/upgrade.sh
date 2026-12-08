#!/bin/sh
# Moves the cluster of the major version before onto the one this image runs
# (opengewerk#1197), in the container of the service postgres-upgrade: the
# image of the database, with the programs of the version before under
# /opt/previous and the volume of the database under /var/lib/postgresql.
#
# The images from PostgreSQL 18 on keep a cluster per major version beside
# each other, /var/lib/postgresql/<version>/docker. A newer image finds no
# cluster of its own version and would set up an empty one; this moves the
# data over first, with pg_upgrade in its copy mode. The cluster before stays
# as it was, untouched: it is the way back, with the image before, until it is
# removed by hand (docs/betrieb.md).
#
# Ends with 0 when there is nothing to move or the move went through, and with
# 1 and a sentence on what happened otherwise. Prints no value of the database.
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
previous=/opt/previous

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

if [ ! -x "$previous/bin/pg_ctl" ]; then
  fail "Die Programme von PostgreSQL $old_major fehlen unter $previous. Gestartet wird nichts, der Cluster von $old_major bleibt unverändert."
fi

previous_major=$("$previous/bin/pg_ctl" --version | sed -n 's/^pg_ctl (PostgreSQL) \([0-9]*\).*/\1/p')
if [ "$previous_major" != "$old_major" ]; then
  fail "Unter $previous liegen die Programme von PostgreSQL $previous_major, der Cluster ist von $old_major. Gestartet wird nichts, der Cluster bleibt unverändert."
fi

say "Der Cluster von PostgreSQL $old_major wird auf $new_major umgezogen. Der alte bleibt unverändert unter $old liegen."

# A move broken off before leaves its half here; it is set up again.
rm -rf "$work"
mkdir -p "$work"
chmod 700 "$work"

# The new cluster as the entrypoint of the image would set it up: the same
# superuser, encoding and locale as the old one (pg_upgrade checks them), and
# with data checksums when the old one has them.
checksums=$("$previous/bin/pg_controldata" "$old" | sed -n 's/^Data page checksum version:[[:space:]]*//p')
if [ "${checksums:-0}" = 0 ]; then
  checksum_flag=--no-data-checksums
else
  checksum_flag=--data-checksums
fi
initdb --pgdata "$work" --username postgres --encoding UTF8 "$checksum_flag" > /dev/null ||
  fail "Der neue Cluster ließ sich nicht anlegen. Der Cluster von $old_major bleibt unverändert."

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
  fail "pg_upgrade ist gescheitert, der Grund steht darüber und unter $work/pg_upgrade_output.d. Der Cluster von $old_major bleibt unverändert; mit dem Abbild davor startet die Instanz wie vorher."

# Who may connect and how, and what was set with ALTER SYSTEM, come from the
# old cluster, as they were.
for file in pg_hba.conf pg_ident.conf postgresql.auto.conf; do
  if [ -f "$old/$file" ]; then
    cp "$old/$file" "$work/$file"
  fi
done

mv "$work" "$new"
say "Der Cluster ist auf PostgreSQL $new_major umgezogen."
