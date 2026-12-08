#!/bin/sh
# Moves a cluster of PostgreSQL 18 with data onto 19 the way start.sh does it
# (opengewerk#1197), with real containers: the cluster set up by the image of
# 18 as an installation has it, then the two services of the profile upgrade,
# then the database of compose.yaml on 19. The server of 18 ends hard, as
# after a crash or a stop cut short, and the move brings its cluster to a
# clean end first. Afterwards the data and both roles are there, a dump of the
# moved database goes back into a database of its own, a second run moves
# nothing, and the image of 18 still starts on the cluster before.
#
#   sh docker/test-database-upgrade.sh
#
# Runs in a compose project of its own and removes it with its volumes at the
# end. Prints what it checks and stops at the first thing that is wrong.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
# One of its own for each run: two runs on the same Docker take nothing of each other.
project=opengewerk-database-upgrade-test-$$
old_image=$(sed -n 's/^[[:space:]]*image:[[:space:]]*\(postgres:18-alpine@sha256:[0-9a-f]\{64\}\).*/\1/p' "$here/compose.yaml" | head -n 1)

# What compose.yaml insists on; only the three of the database are used here.
export COMPOSE_PROJECT_NAME=$project
export POSTGRES_PASSWORD=superuser-for-the-test
export OPENGEWERK_OWNER_PASSWORD="owner-with-a-'-quote"
export OPENGEWERK_APP_PASSWORD=app-for-the-test
export SESSION_SECRET=unused RENDERER_TOKEN=unused TRUSTED_ORIGINS=http://localhost:3000
unset COMPOSE_FILE COMPOSE_PROFILES

compose() {
  docker compose -f "$here/compose.yaml" "$@"
}

ok() {
  printf 'ok   %s\n' "$*"
}

fail() {
  printf 'FAIL %s\n' "$*" >&2
  exit 1
}

old_container=$project-postgres-18
cleanup() {
  docker rm -f "$old_container" > /dev/null 2>&1 || true
  compose --profile upgrade down --volumes --remove-orphans > /dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
cleanup

[ -n "$old_image" ] || fail 'compose.yaml nennt kein Abbild von PostgreSQL 18 für den Umzug'

# The volumes as Compose makes them, with its labels.
compose --profile upgrade run --rm --no-deps -T --entrypoint true postgres-upgrade > /dev/null

# An installation of 18: the cluster as its image sets it up, with both roles
# from postgres-init, and a table of the owner with a row in it.
docker run -d --name "$old_container" \
  --volume "${project}_database:/var/lib/postgresql" \
  --volume "$here/postgres-init:/docker-entrypoint-initdb.d:ro" \
  --env POSTGRES_PASSWORD --env POSTGRES_DB=opengewerk \
  --env OPENGEWERK_OWNER_PASSWORD --env OPENGEWERK_APP_PASSWORD \
  "$old_image" > /dev/null
for _ in $(seq 60); do
  # The image starts a server for its setup first and stops it again; ready
  # is the one that answers over TCP.
  if docker exec "$old_container" pg_isready --host 127.0.0.1 --username postgres --dbname opengewerk > /dev/null 2>&1; then
    break
  fi
  sleep 1
done
docker exec --env PGPASSWORD="$OPENGEWERK_OWNER_PASSWORD" "$old_container" \
  psql --host 127.0.0.1 --username opengewerk_owner --dbname opengewerk --quiet --set ON_ERROR_STOP=1 \
  --command "create table kept (word text); insert into kept values ('Zählerschrank')" > /dev/null
docker exec "$old_container" postgres --version | grep -q 'PostgreSQL) 18\.' ||
  fail 'der Cluster vor dem Umzug ist nicht von PostgreSQL 18'
# Ended hard, as after a crash: the cluster is left in production.
docker kill --signal KILL "$old_container" > /dev/null
docker rm "$old_container" > /dev/null
ok 'ein Cluster von PostgreSQL 18 mit Daten und beiden Rollen, hart beendet'

# What start.sh asks of the volume before it moves anything.
# Fails when the question cannot be asked, which is no answer.
# shellcheck disable=SC2016
pending() {
  answer=$(compose run --rm --no-deps -T --entrypoint sh postgres -c 'new=/var/lib/postgresql/$PG_MAJOR; if [ -f "$new/docker/PG_VERSION" ]; then if [ -f "$new/moved-from" ]; then read -r major sum < "$new/moved-from"; control=/var/lib/postgresql/$major/docker/global/pg_control; [ -f "$control" ] && [ "$(cksum < "$control")" != "$sum" ] && echo diverged; fi; exit 0; fi; for cluster in /var/lib/postgresql/*/docker; do [ -f "$cluster/PG_VERSION" ] && echo older && exit 0; done; exit 0') || return 1
  printf '%s' "$answer" | tr -d '\r'
}
found=$(pending) || fail 'die Frage von start.sh an das Volume scheiterte'
[ "$found" = older ] || fail 'start.sh sähe den Cluster von 18 nicht als umzuziehen'
ok 'die Frage von start.sh findet den Cluster von 18'

# The image of 19 does not start on the volume, as an installation that
# started it before start.sh had moved anything would find. It leaves its empty
# folder behind, which the move has to clear.
# Refused by the server, not cut short by the time.
if timeout 120 docker compose -f "$here/compose.yaml" run --rm --no-deps -T postgres > /dev/null 2>&1; then
  fail 'das Abbild von 19 startete auf dem Volume von 18'
else
  refused=$?
fi
[ "$refused" != 124 ] || fail 'das Abbild von 19 lief auf dem Volume von 18 bis zum Ende der Zeit'
ok 'das Abbild von 19 startet auf dem Volume von 18 nicht'

# What a move broken off before leaves: half a new cluster beside the old one.
# initdb refuses a folder that is not empty, so the move only goes through when
# it clears this first.
compose run --rm --no-deps -T --user postgres --entrypoint sh postgres -c \
  'mkdir -p /var/lib/postgresql/19/upgrading && echo half > /var/lib/postgresql/19/upgrading/PG_VERSION'

# The move, as start.sh runs it.
compose --profile upgrade run --rm --no-deps postgres-previous

# A second move at the same time changes nothing: while another holds the lock
# of the volume, the move ends without touching a cluster.
holder=$(compose run -d --rm --no-deps --user postgres --entrypoint sh postgres -c \
  'exec 9> /var/lib/postgresql/.upgrade.lock; flock 9; touch /var/lib/postgresql/.held; sleep 600' | tr -d '\r')
for _ in $(seq 60); do
  if compose run --rm --no-deps -T --entrypoint sh postgres -c 'test -f /var/lib/postgresql/.held' > /dev/null 2>&1; then
    break
  fi
  sleep 1
done
status=0
out=$(compose --profile upgrade run --rm --no-deps -T postgres-upgrade 2>&1) || status=$?
# 75 is what start.sh tells from a move that failed.
[ "$status" = 75 ] || fail "ein zweiter Umzug neben dem ersten endete mit $status statt 75"
printf '%s' "$out" | grep -qF 'zieht gerade ein anderer Lauf die Datenbank um' ||
  fail "ein zweiter Umzug endete aus einem anderen Grund: $out"
docker rm -f "$holder" > /dev/null
compose run --rm --no-deps -T --entrypoint sh postgres -c \
  'rm /var/lib/postgresql/.held && [ "$(cat /var/lib/postgresql/19/upgrading/PG_VERSION)" = half ] && [ ! -e /var/lib/postgresql/19/docker/PG_VERSION ]' ||
  fail 'der zweite Umzug hat neben dem ersten etwas verändert'
ok 'ein zweiter Umzug zur selben Zeit ändert nichts'

compose --profile upgrade run --rm --no-deps postgres-upgrade
ok 'der Umzug ist durchgelaufen'

found=$(pending) || fail 'die Frage von start.sh an das Volume scheiterte nach dem Umzug'
[ -z "$found" ] || fail 'nach dem Umzug sähe start.sh noch etwas umzuziehen'
ok 'danach findet die Frage von start.sh nichts mehr'

# The database of compose.yaml on 19, on the moved cluster.
compose up -d --wait --wait-timeout 120 postgres > /dev/null
compose exec -T postgres postgres --version | grep -q 'PostgreSQL) 19\.' ||
  fail 'die Datenbank läuft nicht auf PostgreSQL 19'
# Signed in over the network of the stack, as the application and the
# migration do: on 127.0.0.1 the image lets anybody in without a password, and
# a move that lost the rules of pg_hba.conf or the passwords would pass there.
over_network() {
  role=$1 password=$2
  shift 2
  docker run --rm --network "${project}_default" --env PGPASSWORD="$password" --entrypoint psql "$old_image" \
    --host postgres --username "$role" --dbname opengewerk --tuples-only --no-align --set ON_ERROR_STOP=1 "$@"
}
[ "$(over_network opengewerk_owner "$OPENGEWERK_OWNER_PASSWORD" --command 'select word from kept' | tr -d '\r')" = 'Zählerschrank' ] ||
  fail 'die Zeile von vorher fehlt nach dem Umzug, oder der Eigentümer kommt über das Netz nicht hinein'
ok 'die Daten sind auf 19 da, der Eigentümer meldet sich über das Netz mit seinem Passwort an'
over_network opengewerk_app "$OPENGEWERK_APP_PASSWORD" --command 'select 1' > /dev/null ||
  fail 'die Rolle der Anwendung kann sich nach dem Umzug nicht über das Netz anmelden'
if over_network opengewerk_app wrong-password --command 'select 1' > /dev/null 2>&1; then
  fail 'nach dem Umzug kommt die Anwendung mit einem falschen Passwort hinein'
fi
ok 'die Rolle der Anwendung meldet sich über das Netz an, nur mit ihrem Passwort'


# A dump of the moved database goes back into a database of its own: first
# whole into a file, so that a dump that fails halfway is not taken for one.
dump=$(mktemp)
compose exec -T postgres pg_dump --username postgres --dbname opengewerk > "$dump" ||
  fail 'die umgezogene Datenbank ließ sich nicht abziehen'
compose exec -T postgres createdb --username postgres restored ||
  fail 'die Datenbank zum Zurückspielen ließ sich nicht anlegen'
compose exec -T postgres psql --username postgres --dbname restored --quiet --set ON_ERROR_STOP=1 < "$dump" > /dev/null ||
  fail 'der Abzug der umgezogenen Datenbank ließ sich nicht zurückspielen'
rm -f "$dump"
[ "$(compose exec -T postgres psql --username postgres --dbname restored --tuples-only --no-align \
  --command 'select word from kept' | tr -d '\r')" = 'Zählerschrank' ] ||
  fail 'nach dem Zurückspielen fehlt die Zeile'
ok 'ein Abzug der umgezogenen Datenbank lässt sich zurückspielen'

# A second run, as the next start does it: nothing to move.
compose stop postgres > /dev/null
again=$(compose --profile upgrade run --rm --no-deps -T postgres-upgrade) ||
  fail 'ein zweiter Lauf scheiterte'
printf '%s' "$again" | grep -q 'umzuziehen ist nichts' ||
  fail 'ein zweiter Lauf hätte wieder umgezogen'
ok 'ein zweiter Lauf zieht nichts um'

# The way back: the image of 18 starts on the cluster before, with the row.
docker run -d --name "$old_container" --volume "${project}_database:/var/lib/postgresql" \
  --env POSTGRES_PASSWORD "$old_image" > /dev/null
for _ in $(seq 60); do
  if docker exec "$old_container" pg_isready --host 127.0.0.1 --username postgres --dbname opengewerk > /dev/null 2>&1; then
    break
  fi
  sleep 1
done
[ "$(docker exec "$old_container" psql --username postgres --dbname opengewerk --tuples-only --no-align \
  --command 'select word from kept' | tr -d '\r')" = 'Zählerschrank' ] ||
  fail 'das Abbild von 18 startet auf dem Cluster davor nicht mit seinen Daten'
ok 'der Weg zurück: das Abbild von 18 startet auf dem Cluster davor, mit seinen Daten'

# After that way back the moved cluster lacks what 18 wrote since: the next
# start must not take it.
docker exec "$old_container" psql --username postgres --dbname opengewerk --quiet \
  --command "insert into kept values ('Wechselrichter')" > /dev/null
docker stop "$old_container" > /dev/null
found=$(pending) || fail 'die Frage von start.sh an das Volume scheiterte nach dem Weg zurück'
[ "$found" = diverged ] || fail 'start.sh nähme nach dem Weg zurück den älteren Cluster von 19'
ok 'nach dem Weg zurück nimmt start.sh den älteren Cluster von 19 nicht'
