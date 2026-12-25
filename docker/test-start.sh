#!/bin/sh
# Exercises the choice start.sh makes (#155), with a docker that only writes
# down what it was asked: a checkout of the source builds, a release kit pulls
# the version in its compose.yaml and builds nothing, and a version in the .env
# or the environment wins. And what it says about the setup code (#215): where
# it is while the instance is empty, never what it is. And another
# application with these scripts and its own folder (opengewerk-haustechnik#14).
# What the containers then do is the job of the CI run that starts the whole
# stack.
#
# Prints what it checks and stops at the first thing that is wrong.
set -eu

source_dir=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

mkdir -p "$work/bin" "$work/docker"
cp "$source_dir/start.sh" "$source_dir/setup.sh" "$source_dir/.env.example" \
  "$source_dir/compose.yaml" "$source_dir/application.env" "$work/docker/"

# Every call as one line: the version it saw in the environment, then the
# arguments. Which variable holds the version is the prefix of the application
# that starts, OPENGEWERK_VERSION unless WATCHED names another. "docker compose
# version" answers like the real one does, and "docker info" with the version
# of the engine in DOCKER_SERVER, 28.3.3 when it is not set, and its ID. The one
# question start.sh asks the running application, whether it still waits for
# its first run, is answered with SETUP_NEEDED, false when it is not set and
# nothing at all when it is empty. Whether the role of the application is
# still locked after the migrations is answered with APP_LOCKED, f when it is
# not set; "fails" makes the question fail.
cat > "$work/bin/docker" <<'FAKE'
#!/bin/sh
# HANG_UNTIL holds every call until that file is there, for a start that is
# killed while it waits on Docker.
if [ -n "${HANG_UNTIL:-}" ]; then
  while [ ! -e "$HANG_UNTIL" ]; do sleep 0.1; done
fi
eval "seen=\${${WATCHED:-OPENGEWERK_VERSION}:-}"
printf '%s|%s\n' "$seen" "$*" >> "$CALLS"
case "$*" in
  *' exec -T app '*) printf '%s' "${SETUP_NEEDED-false}" ;;
  *' exec -T postgres psql '*rolcanlogin*)
    [ "${APP_LOCKED:-f}" != fails ] || exit 2
    printf '%s\n' "${APP_LOCKED:-f}"
    ;;
  "info --format {{.ServerVersion}}|{{.ID}}")
    # The engine answers its version and its ID at once. DOCKER_SERVERS and
    # DOCKER_IDS answer the questions in turn, the last one for every
    # question after, as an engine swapped meanwhile behind the same context
    # would; else DOCKER_SERVER and DOCKER_ID answer all of them.
    echo asked >> "$CALLS.engine"
    asked=$(wc -l < "$CALLS.engine")
    if [ -n "${DOCKER_SERVERS:-}" ]; then
      server=$(printf '%s\n' "$DOCKER_SERVERS" | awk -v n="$asked" '{ print (n <= NF ? $n : $NF) }')
    else
      server=${DOCKER_SERVER-28.3.3}
    fi
    if [ -n "${DOCKER_IDS:-}" ]; then
      id=$(printf '%s\n' "$DOCKER_IDS" | awk -v n="$asked" '{ print (n <= NF ? $n : $NF) }')
    else
      id=${DOCKER_ID-engine-1}
    fi
    printf '%s|%s\n' "$server" "$id"
    ;;
  'info --format '* | 'version --format '*)
    echo 'nur {{.ServerVersion}}|{{.ID}} fragt start.sh' >&2
    exit 1
    ;;
  'compose -f '*' config')
    # CONFIG_FAILS makes it fail.
    [ -z "${CONFIG_FAILS:-}" ] || exit 1
    printf 'name: opengewerk\nservices:\n'
    ;;
  'volume ls --quiet --filter label=com.docker.compose.project=opengewerk --filter label=com.docker.compose.volume=database')
    # VOLUME_LABELS=no for a volume Compose did not make, without its labels.
    [ "${VOLUME_LABELS:-yes}" = no ] || printf 'opengewerk_database\n'
    ;;
  'volume inspect opengewerk_database')
    # VOLUME_NAMED=no when there is none by that name either.
    [ "${VOLUME_NAMED:-yes}" = yes ] || exit 1
    printf '[]\n'
    ;;
  'ps --quiet --filter volume=opengewerk_database')
    # A container that still runs on the data: VOLUME_IN_USE, none when empty.
    [ -z "${VOLUME_IN_USE:-}" ] || printf '%s\n' "$VOLUME_IN_USE"
    ;;
  'context show')
    [ -z "${CONTEXT_FAILS:-}" ] || exit 1
    printf '%s\n' "${CONTEXT_IN_USE-default}"
    ;;
  'compose -f '*' --profile upgrade config --services')
    # The same names with the profile of the move of a cluster (#1197), whose
    # service start.sh looks for; SERVICES_FAIL makes the list fail.
    [ -z "${SERVICES_FAIL:-}" ] || exit 1
    all="$*"
    file=${all#compose -f }
    sed -n 's/^  \([a-z][a-z-]*\):$/\1/p' "${file% --profile upgrade config --services}"
    ;;
  *' run --rm --no-deps -T --entrypoint sh postgres -c '*)
    # What the volume holds: CLUSTER as the question answers it, "older" for
    # a cluster of the version before and none of the current one, nothing
    # when there is nothing to move; "fails" makes the question fail.
    [ "${CLUSTER:-}" != fails ] || exit 2
    printf '%s' "${CLUSTER:-}"
    ;;
  *' --profile upgrade run --rm --no-deps postgres-upgrade')
    [ "${MOVE_FAILS:-}" != yes ] || exit 1
    # Another move holds the volume.
    [ "${MOVE_FAILS:-}" != busy ] || exit 75
    ;;
  *' ps --status running --quiet postgres')
    # Whether the database ran before the move: POSTGRES_RUNNING, not when
    # it is not set; PS_FAILS makes the question fail.
    [ -z "${PS_FAILS:-}" ] || exit 1
    printf '%s' "${POSTGRES_RUNNING:-}"
    ;;
  'compose -f '*' config --services')
    # The names at the second level of the compose.yaml named, as near to the
    # services as start.sh needs: whether one of them is the updater.
    # Taken whole first: how # acts on $* is left open by POSIX, dash cuts
    # the whole string and bash each argument on its own (#1116).
    all="$*"
    file=${all#compose -f }
    sed -n 's/^  \([a-z][a-z-]*\):$/\1/p' "${file% config --services}"
    ;;
esac
FAKE
chmod +x "$work/bin/docker"

# The Docker of the machine, before the one above takes its place: case 9b
# asks it what Docker Compose makes of a kit.
real_docker=$(command -v docker || true)

CALLS="$work/calls"
PATH="$work/bin:$PATH"
export CALLS PATH
# Which engine start.sh talks to is what case 13 checks; nothing of the
# machine this runs on comes in, a version exported in its shell neither
# (#1124).
unset HANG_UNTIL DOCKER_CONTEXT DOCKER_HOST CONTEXT_FAILS CONTEXT_IN_USE DOCKER_SERVER DOCKER_SERVERS DOCKER_ID DOCKER_IDS \
  WATCHED SETUP_NEEDED TRUSTED_ORIGINS APP_LOCKED OPENGEWERK_VERSION CLUSTER MOVE_FAILS POSTGRES_RUNNING \
  BACKUP_AGE_RECIPIENT

check() {
  printf 'check: %s\n' "$1"
}

# An if and not "! grep": set -e leaves out a negated command, so a check
# written that way could never fail.
absent() {
  if grep -q -- "$1" "$CALLS"; then
    printf 'FEHLER: aufgerufen wurde%s\n' "$1"
    exit 1
  fi
}

start() {
  : > "$CALLS"
  OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null > /dev/null 2>&1
}

pin() {
  sed "s/^OPENGEWERK_VERSION=.*/OPENGEWERK_VERSION=$1/" "$work/docker/.env" > "$work/docker/.env.new"
  mv "$work/docker/.env.new" "$work/docker/.env"
}

pulled() {
  grep -q "^$1|compose -f .*compose.yaml pull --policy missing\$" "$CALLS"
  grep -q "^$1|compose -f .*compose.yaml run --rm migrate\$" "$CALLS"
  grep -q "^$1|compose -f .*compose.yaml up -d --wait" "$CALLS"
  absent ' build'
}

# 1. A checkout: "source" in compose.yaml, nothing in the .env. The backup is
# built along with the application, and the service for updates (#1093).
start
grep -q '|compose -f .*compose.yaml build migrate backup-schedule updater$' "$CALLS"
grep -q '|compose -f .*compose.yaml run --rm migrate$' "$CALLS"
absent ' pull'
check 'Quelltext: Anwendung, Sicherung und Dienst für Aktualisierungen gebaut, nichts geholt'

# 1b. Between the migration and the start, the application gets its login
# back if a restore of an older backup left it locked (#988): after the
# migration, so that it never works on the older schema, and before the
# start, which would otherwise wait for an application that cannot sign in.
# The call that gives it back is the one whose statement comes on stdin, so
# its arguments end with ON_ERROR_STOP; the question of 1c ends with its
# statement and does not count here.
awk '/\|compose -f .*compose.yaml run --rm migrate$/ { migrated = NR }
  /\|compose -f .*compose.yaml exec -T postgres psql .*--set ON_ERROR_STOP=1$/ { unlocked = NR }
  /\|compose -f .*compose.yaml up -d --wait/ { started = NR }
  END { exit !(migrated && unlocked && started && migrated < unlocked && unlocked < started) }' "$CALLS" || {
  echo 'FEHLER: die Anmeldung nach einem Zurückspielen kommt nicht zwischen Migration und Start zurück'
  cat "$CALLS"
  exit 1
}
check 'Zurückspielen: die Anmeldung der Anwendung kommt nach der Migration zurück, vor dem Start'

# 1c. A role still locked after that carries no note: a restore is under way,
# did not go through, or could not give the login back (#1012). Neither the
# application nor the nightly backup starts then, and the start says why. A
# question that fails stops the start the same way.
refused_start() {
  : > "$CALLS"
  status=0
  APP_LOCKED=$1 OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null > "$work/out" 2>&1 || status=$?
  if [ "$status" -eq 0 ] || ! grep -q -- "$2" "$work/out"; then
    printf 'FEHLER: start.sh mit APP_LOCKED=%s endete mit %s und sagte:\n' "$1" "$status"
    cat "$work/out"
    exit 1
  fi
  absent ' up -d'
}
refused_start t 'Die Anwendung ist ausgesperrt'
refused_start fails 'ließ sich nicht prüfen'
check 'Gesperrte Anwendung ohne Vermerk: weder Anwendung noch nächtliche Sicherung gestartet'

# 2. A release kit: the version in compose.yaml, written there the way the
# release workflow writes it.
sed 's/OPENGEWERK_VERSION:-source}/OPENGEWERK_VERSION:-0.3.0}/' "$work/docker/compose.yaml" > "$work/docker/compose.kit"
mv "$work/docker/compose.kit" "$work/docker/compose.yaml"
start
pulled '0\.3\.0'
check 'Paket: Fassung 0.3.0 geholt, nichts gebaut'

# 3. A version in the .env wins over the kit, also written by hand on Windows.
pin 0.9.1
start
pulled '0\.9\.1'
check 'Fassung aus der .env geht vor'

printf 'OPENGEWERK_VERSION="0.9.2" # pinned\r\n' > "$work/docker/.env.line"
grep -v '^OPENGEWERK_VERSION=' "$work/docker/.env" >> "$work/docker/.env.line"
mv "$work/docker/.env.line" "$work/docker/.env"
start
pulled '0\.9\.2'
check 'Anführungszeichen, Kommentar und Zeilenende aus Windows gehören nicht zur Fassung'

# A comment in another encoding than UTF-8 after the version, read by a shell
# under UTF-8: it goes as a whole all the same. The line of 3b comes back
# after, written whole, since a sed under UTF-8 would not replace this one.
printf 'OPENGEWERK_VERSION=0.9.3 # f\374r den Test\n' > "$work/docker/.env.line"
grep -v '^OPENGEWERK_VERSION=' "$work/docker/.env" >> "$work/docker/.env.line"
mv "$work/docker/.env.line" "$work/docker/.env"
LC_ALL=C.UTF-8
export LC_ALL
start
unset LC_ALL
pulled '0\.9\.3'
printf 'OPENGEWERK_VERSION="0.9.2" # pinned\r\n' > "$work/docker/.env.line"
grep -v '^OPENGEWERK_VERSION=' "$work/docker/.env" >> "$work/docker/.env.line"
mv "$work/docker/.env.line" "$work/docker/.env"
check 'ein Kommentar in einer anderen Kodierung gehört auch unter UTF-8 nicht zur Fassung'

# 4. And the environment over the .env, as Docker Compose has it. 0.10.0 is
# later than the 0.9.0 the updater came with as a number, not as text.
: > "$CALLS"
OPENGEWERK_VERSION=0.10.0 OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null > /dev/null 2>&1
pulled '0\.10\.0'
check 'Fassung aus der Umgebung geht vor'

# 5. An .env from before #155 says "latest". In a kit that would build with
# no source to build from; setup.sh empties it, and the kit pulls its own.
pin latest
start
pulled '0\.3\.0'
check 'latest aus einer alten .env: das Paket holt seine Fassung'

# 6. An instance nobody has set up yet (#215): one line on where the setup
# code is, with the name of the variable and the file, and the code itself in
# none of what start.sh prints.
code=$(grep '^SETUP_CODE=' "$work/docker/.env" | cut -d= -f2-)
test -n "$code"
: > "$CALLS"
out=$(SETUP_NEEDED=true OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null 2>&1)
printf '%s\n' "$out"
printf '%s' "$out" | grep -q 'Einrichtungscode, er steht in docker/.env unter SETUP_CODE'
if printf '%s' "$out" | grep -qF "$code"; then
  echo 'FEHLER: der Einrichtungscode steht in der Ausgabe'
  exit 1
fi
grep -q '|compose -f .*compose.yaml exec -T app node -e ' "$CALLS"
check 'leere Instanz: nennt, wo der Einrichtungscode steht, und nicht den Code'

# 7. Set up, or no answer at all: not a word about the code.
for answer in false ''; do
  out=$(SETUP_NEEDED=$answer OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null 2>&1)
  if printf '%s' "$out" | grep -q 'Einrichtungscode'; then
    echo 'FEHLER: eine eingerichtete Instanz bekommt den Hinweis auf den Einrichtungscode'
    exit 1
  fi
done
check 'eingerichtete Instanz: kein Hinweis'

# 8. Another application: the scripts of this folder, its material in a folder
# of its own, named in APPLICATION_DIRECTORY (opengewerk-haustechnik#14). Its
# compose.yaml, its .env, its version variable and its name in every line; the
# version of the first application in the environment changes nothing.
probe="$work/probe"
mkdir -p "$probe"
cat > "$probe/application.env" <<'APPLICATION'
APPLICATION_NAME='Probewerk'
APPLICATION_PREFIX='PROBEWERK'
APPLICATION_EXAMPLE_ADDRESS='https://probewerk.meinbetrieb.de'
APPLICATION
sed 's/OPENGEWERK_/PROBEWERK_/g' "$source_dir/.env.example" > "$probe/.env.example"
sed -e 's/OPENGEWERK_/PROBEWERK_/g' -e 's/PROBEWERK_VERSION:-source}/PROBEWERK_VERSION:-1.0.0}/' \
  "$source_dir/compose.yaml" > "$probe/compose.yaml"

probe_start() {
  : > "$CALLS"
  WATCHED=PROBEWERK_VERSION OPENGEWERK_VERSION=9.9.9 PROBEWERK_ADDRESS=http://127.0.0.1:23900 \
    APPLICATION_DIRECTORY="$probe" sh "$work/docker/start.sh" < /dev/null 2>&1
}

ours=$(sha256sum "$work/docker/.env" | cut -d' ' -f1)
out=$(probe_start)
printf '%s\n' "$out"
grep -q "^1\.0\.0|compose -f $probe/compose.yaml pull --policy missing\$" "$CALLS"
grep -q "^1\.0\.0|compose -f $probe/compose.yaml run --rm migrate\$" "$CALLS"
absent ' build'
absent "$work/docker/compose.yaml"
grep -q '^TRUSTED_ORIGINS=http://127.0.0.1:23900$' "$probe/.env"
test "$(sha256sum "$work/docker/.env" | cut -d' ' -f1)" = "$ours"
if printf '%s\n' "$out" | grep -qv '^Probewerk: '; then
  echo 'FEHLER: eine Zeile beginnt nicht mit dem Namen der Anwendung'
  exit 1
fi
if printf '%s' "$out" | grep -q 'OpenGewerk'; then
  echo 'FEHLER: die zweite Anwendung bekommt den Namen der ersten zu lesen'
  exit 1
fi
check 'zweite Anwendung: ihre compose.yaml und Fassung, ihr Name, die .env der ersten unberührt'

sed 's/^PROBEWERK_VERSION=.*/PROBEWERK_VERSION=1.0.1/' "$probe/.env" > "$probe/.env.new"
mv "$probe/.env.new" "$probe/.env"
probe_start > /dev/null
grep -q "^1\.0\.1|compose -f $probe/compose.yaml pull --policy missing\$" "$CALLS"
check 'zweite Anwendung: ihre Fassung aus ihrer .env geht vor'

# A prefix that is no beginning of a variable stops before anything is called.
printf "APPLICATION_NAME='Probewerk'\nAPPLICATION_PREFIX='PROBE-WERK'\n" > "$probe/application.env"
: > "$CALLS"
if out=$(APPLICATION_DIRECTORY="$probe" sh "$work/docker/start.sh" < /dev/null 2>&1); then
  echo 'FEHLER: ein Präfix mit Bindestrich lief durch'
  exit 1
fi
printf '%s' "$out" | grep -q 'kein Präfix für Variablen'
test ! -s "$CALLS"
check 'zweite Anwendung: falsches Präfix abgelehnt, bevor Docker gefragt wird'

# 9. A kit with digests (#687), packed the way the release packs it: its own
# version and no other, a version in the .env notwithstanding, and the
# signature of each image of the application checked against the release
# workflow before anything is pulled. Not the renderer, which nobody here
# signs.
cp "$source_dir/compose.yaml" "$work/docker/compose.yaml"
app_digest="sha256:$(printf '%064d' 1)"
backup_digest="sha256:$(printf '%064d' 2)"
updater_digest="sha256:$(printf '%064d' 3)"
sh "$source_dir/kit-images.sh" "$work/docker/compose.yaml" OPENGEWERK 0.6.0 \
  "ghcr.io/opengewerk/opengewerk@$app_digest" "ghcr.io/opengewerk/backup@$backup_digest" \
  "ghcr.io/opengewerk/updater@$updater_digest"

cat > "$work/bin/cosign" <<'FAKE'
#!/bin/sh
printf 'cosign|%s\n' "$*" >> "$CALLS"
if [ -n "${COSIGN_REFUSES:-}" ]; then
  echo 'Error: no matching signatures' >&2
  exit 1
fi
FAKE
chmod +x "$work/bin/cosign"

said() {
  : > "$CALLS"
  OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null 2>&1
}

identity='https://github.com/OpenGewerk/opengewerk/.github/workflows/release.yml@refs/tags/v0.6.0'
pin 0.2.1
out=$(said)
for image in "ghcr.io/opengewerk/opengewerk:0.6.0@$app_digest" "ghcr.io/opengewerk/backup:0.6.0@$backup_digest" \
  "ghcr.io/opengewerk/updater:0.6.0@$updater_digest"; do
  grep -qF "cosign|verify --certificate-identity $identity --certificate-oidc-issuer https://token.actions.githubusercontent.com $image" "$CALLS"
done
absent 'cosign|.*browserless'
pulled '0\.6\.0'
first_pull=$(grep -n 'pull --policy missing' "$CALLS" | head -n 1 | cut -d: -f1)
last_check=$(grep -n '^cosign|' "$CALLS" | tail -n 1 | cut -d: -f1)
test "$last_check" -lt "$first_pull"
printf '%s' "$out" | grep -q 'In der .env steht OPENGEWERK_VERSION=0.2.1. Dieses Paket ist die Fassung 0.6.0'
# Its own version in the .env is not asked against x-since either: the
# updater of this kit says 0.9.0, as copied from the checkout.
pin 0.6.0
said > /dev/null
pulled '0\.6\.0'
pin 0.2.1
out=$(env OPENGEWERK_VERSION=0.2.5 OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null 2>&1)
printf '%s' "$out" | grep -q 'In der Umgebung steht OPENGEWERK_VERSION=0.2.5. Dieses Paket ist die Fassung 0.6.0' || {
  printf 'FEHLER: start.sh nannte eine Fassung aus der Umgebung nicht als solche:\n%s\n' "$out"
  exit 1
}
printf '%s' "$out" | grep -q 'Die Signaturen der Abbilder sind geprüft.'
check 'Paket mit Digest: seine Fassung, jede Signatur geprüft, bevor etwas geholt wird'

# 9b. And the application names that version, whatever the .env says
# (#1118): kit-images.sh writes it as a value into its environment, the
# expression behind it as a comment for start.sh and the updater. With a
# Docker on the machine, as in the CI, Docker Compose itself says what the
# application gets with 0.2.1 in the .env.
grep -q "^      OPENGEWERK_VERSION: '0.6.0' # \${OPENGEWERK_VERSION:-0.6.0}\$" "$work/docker/compose.yaml" || {
  echo 'FEHLER: das Paket mit Digest nennt seine Fassung nicht als Wert in der Umgebung der Anwendung'
  grep -n 'OPENGEWERK_VERSION' "$work/docker/compose.yaml"
  exit 1
}
if [ -n "$real_docker" ]; then
  named=$("$real_docker" compose -f "$work/docker/compose.yaml" config --format json |
    sed -n 's/.*"OPENGEWERK_VERSION": *"\([^"]*\)".*/\1/p' | sort -u)
  test "$named" = 0.6.0 || {
    printf 'FEHLER: Docker Compose gibt der Anwendung %s statt 0.6.0\n' "$named"
    exit 1
  }
elif [ -n "${CI:-}" ]; then
  echo 'FEHLER: in der CI fehlt docker für den Blick von Docker Compose'
  exit 1
fi
check 'Paket mit Digest: die Anwendung nennt seine Fassung, auch mit einer anderen in der .env'

# 10. A signature that does not hold stops the start before anything is
# pulled or migrated, and says why.
if out=$(COSIGN_REFUSES=1 said); then
  echo 'FEHLER: eine abgelehnte Signatur lief durch'
  exit 1
fi
printf '%s' "$out" | grep -q 'ließ sich nicht bestätigen'
printf '%s' "$out" | grep -q 'no matching signatures'
absent ' pull'
absent ' run --rm migrate'
check 'Paket mit Digest: abgelehnte Signatur hält den Start an'

# 11. Without cosign the start goes on and says how to check by hand.
out=$(COSIGN="$work/no-cosign" said)
printf '%s' "$out" | grep -q 'cosign fehlt auf dieser Maschine'
printf '%s' "$out" | grep -qF "cosign verify --certificate-identity $identity"
absent '^cosign|'
pulled '0\.6\.0'
check 'Paket mit Digest ohne cosign: sagt, wie man von Hand prüft'

# 12. The version of the engine (#985): below 28.3.3, or one that cannot be
# read as numbers, stops the start before anything is pulled, built or set
# up; 28.3.3 and newer, a suffix of a distribution included, starts.
for engine in 27.5.1 28.3.2 28.2.0 dev 28.4.dev 28.3.3-rc.1 '28.3.3~rc1' '' 28garbage.4.0 28.4x.0 '28.3.3x' 28.3.3.dev 28.3.3.1 '28.3.3 '; do
  : > "$CALLS"
  rm -f "$work/docker/.env"
  if out=$(DOCKER_SERVER=$engine OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null 2>&1); then
    printf 'FEHLER: Docker "%s" lief durch\n' "$engine"
    exit 1
  fi
  printf '%s' "$out" | grep -q 'braucht Docker Engine ab'
  absent 'compose -f'
  if [ -f "$work/docker/.env" ]; then
    printf 'FEHLER: mit Docker "%s" wurde erst eingerichtet, dann abgelehnt
' "$engine"
    exit 1
  fi
done
check 'Docker unter 28.3.3 oder ohne lesbare Fassung: abgelehnt, bevor etwas geholt oder eingerichtet wird'

for engine in 28.3.3 28.4.0 29.0.0 28.10.1 '29.4.2+dfsg1' 28.3.3+ds1 29.0.0-rc.1; do
  : > "$CALLS"
  DOCKER_SERVER=$engine OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null > /dev/null 2>&1 || {
    printf 'FEHLER: Docker "%s" wurde abgelehnt\n' "$engine"
    exit 1
  }
  grep -q 'compose -f .*compose.yaml up -d --wait' "$CALLS"
done
check 'Docker ab 28.3.3 startet'

# Every question for the version of the engine, four in a run that starts (at
# the beginning, before the migrations, right after them and before the
# start), was asked with $1 in the watched variable, and no other.
every_version_question_in() {
  all_questions=$(grep -c '|info --format {{.ServerVersion}}|{{.ID}}$' "$CALLS" || true)
  these=$(grep -c "^$1|info --format {{.ServerVersion}}|{{.ID}}\$" "$CALLS" || true)
  [ "$all_questions" -eq 4 ] && [ "$these" -eq 4 ] || {
    printf 'FEHLER: %s von %s Fragen nach der Engine liefen mit "%s"\n' "$these" "$all_questions" "$1"
    cat "$CALLS"
    exit 1
  }
  # And every other call of docker that talks to an engine, pull, run and up
  # among them, with the same, whether the context was read or set before.
  # "compose version" asks the local plugin and "context show" the CLI, not
  # an engine; cosign is no call of docker.
  elsewhere=$(awk -v prefix="$1|" '!/^cosign[|]/ && !/[|]compose version$/ && !/[|]context show$/ &&
    index($0, prefix) != 1 { n++ }
    END { print n + 0 }' "$CALLS")
  [ "$elsewhere" -eq 0 ] || {
    printf 'FEHLER: %s Aufrufe von docker liefen nicht mit "%s"\n' "$elsewhere" "$1"
    cat "$CALLS"
    exit 1
  }
}

# 13. The engine checked is the one compose talks to (#985): the context in use
# when start.sh began holds for every call after, and one set beforehand, or
# DOCKER_HOST, is left as it is.
: > "$CALLS"
WATCHED=DOCKER_CONTEXT CONTEXT_IN_USE=nachbar OPENGEWERK_ADDRESS=http://127.0.0.1:23700 \
  sh "$work/docker/start.sh" < /dev/null > /dev/null 2>&1
every_version_question_in nachbar &&
  grep -q '^nachbar|compose -f .*compose.yaml up -d --wait' "$CALLS" || {
  echo 'FEHLER: Prüfung und compose liefen nicht im selben, festgehaltenen Kontext'
  cat "$CALLS"
  exit 1
}
: > "$CALLS"
DOCKER_CONTEXT=eigener WATCHED=DOCKER_CONTEXT CONTEXT_IN_USE=nachbar OPENGEWERK_ADDRESS=http://127.0.0.1:23700 \
  sh "$work/docker/start.sh" < /dev/null > /dev/null 2>&1
every_version_question_in eigener
grep -q '^eigener|compose -f .*compose.yaml up -d --wait' "$CALLS"
: > "$CALLS"
DOCKER_HOST=tcp://127.0.0.1:2375 WATCHED=DOCKER_CONTEXT CONTEXT_IN_USE=nachbar OPENGEWERK_ADDRESS=http://127.0.0.1:23700 \
  sh "$work/docker/start.sh" < /dev/null > /dev/null 2>&1
grep -q '^|compose -f .*compose.yaml up -d --wait' "$CALLS"
: > "$CALLS"
DOCKER_HOST=tcp://127.0.0.1:2375 WATCHED=DOCKER_HOST CONTEXT_IN_USE=nachbar OPENGEWERK_ADDRESS=http://127.0.0.1:23700 \
  sh "$work/docker/start.sh" < /dev/null > /dev/null 2>&1
every_version_question_in tcp://127.0.0.1:2375
grep -q '^tcp://127.0.0.1:2375|compose -f .*compose.yaml up -d --wait' "$CALLS"
: > "$CALLS"
if out=$(CONTEXT_IN_USE='' OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null 2>&1); then
  echo 'FEHLER: ohne lesbaren Kontext lief der Start durch'
  exit 1
fi
printf '%s' "$out" | grep -q 'nennt keinen Kontext.*CLI vor 23.0'
absent 'compose -f'
# A CLI before 23.0 knows no "context show": the version still speaks first.
: > "$CALLS"
rm -f "$work/docker/.env"
if out=$(CONTEXT_FAILS=1 DOCKER_SERVER=20.10.24 OPENGEWERK_ADDRESS=http://127.0.0.1:23700 \
  sh "$work/docker/start.sh" < /dev/null 2>&1); then
  echo 'FEHLER: eine alte Docker-CLI ohne Kontext lief durch'
  exit 1
fi
printf '%s' "$out" | grep -q 'Docker meldet die Fassung "20.10.24"'
absent 'compose -f'
test ! -f "$work/docker/.env"
check 'Docker: Prüfung und Start im selben Kontext, ein gesetzter Kontext oder DOCKER_HOST bleibt, ohne Kontext kein Start'

# 14. An engine that changed behind the same context between the checks is
# asked again before each step that starts containers and right after the
# migrations: too old before the migrations, nothing starts; too old right
# after them, the login of a restore does not come back; too old only before
# the start, the migrations ran and the login came back, but the application
# does not start.
: > "$CALLS"
rm -f "$CALLS.engine"
if out=$(DOCKER_SERVERS='28.3.3 27.5.1' OPENGEWERK_ADDRESS=http://127.0.0.1:23700 \
  sh "$work/docker/start.sh" < /dev/null 2>&1); then
  echo 'FEHLER: eine Engine, die vor den Migrationen zu alt wurde, startete Container'
  exit 1
fi
printf '%s' "$out" | grep -q 'Docker meldet die Fassung "27.5.1"'
if printf '%s' "$out" | grep -q 'schon auf dem neuen Stand'; then
  echo 'FEHLER: vor den Migrationen hieß es, die Datenbank sei schon auf dem neuen Stand'
  exit 1
fi
absent 'run --rm migrate'
absent 'up -d'
: > "$CALLS"
rm -f "$CALLS.engine"
if out=$(DOCKER_SERVERS='28.3.3 28.3.3 27.5.1' OPENGEWERK_ADDRESS=http://127.0.0.1:23700 \
  sh "$work/docker/start.sh" < /dev/null 2>&1); then
  echo 'FEHLER: eine Engine, die nach den Migrationen zu alt wurde, startete die Anwendung'
  exit 1
fi
printf '%s' "$out" | grep -q 'Docker meldet die Fassung "27.5.1"'
printf '%s' "$out" | grep -q 'schon auf dem neuen Stand' || {
  echo 'FEHLER: nach den Migrationen sagte die Meldung nicht, dass die Datenbank schon migriert ist'
  exit 1
}
grep -q 'run --rm migrate$' "$CALLS"
absent 'exec -T postgres psql'
absent 'up -d'
: > "$CALLS"
rm -f "$CALLS.engine"
if out=$(DOCKER_SERVERS='28.3.3 28.3.3 28.3.3 27.5.1' OPENGEWERK_ADDRESS=http://127.0.0.1:23700 \
  sh "$work/docker/start.sh" < /dev/null 2>&1); then
  echo 'FEHLER: eine Engine, die erst vor dem Start zu alt wurde, startete die Anwendung'
  exit 1
fi
printf '%s' "$out" | grep -q 'Docker meldet die Fassung "27.5.1".*schon auf dem neuen Stand'
grep -q 'run --rm migrate$' "$CALLS"
grep -q 'exec -T postgres psql' "$CALLS"
absent 'up -d'
rm -f "$CALLS.engine"
check 'Docker: vor jedem Schritt, der Container startet, wird die Engine noch einmal gefragt'

# 15. Another engine behind the same context, new enough as well: before the
# migrations nothing starts, after them the application does not start on
# it; an engine without an ID starts nothing.
: > "$CALLS"
rm -f "$CALLS.engine"
if out=$(DOCKER_IDS='erste zweite' OPENGEWERK_ADDRESS=http://127.0.0.1:23700 \
  sh "$work/docker/start.sh" < /dev/null 2>&1); then
  echo 'FEHLER: eine andere Engine vor den Migrationen bekam Container'
  exit 1
fi
printf '%s' "$out" | grep -q 'eine andere Engine'
absent 'run --rm migrate'
absent 'up -d'
: > "$CALLS"
rm -f "$CALLS.engine"
if out=$(DOCKER_IDS='erste erste zweite' OPENGEWERK_ADDRESS=http://127.0.0.1:23700 \
  sh "$work/docker/start.sh" < /dev/null 2>&1); then
  echo 'FEHLER: eine andere Engine nach den Migrationen startete die Anwendung'
  exit 1
fi
printf '%s' "$out" | grep -q 'eine andere Engine.*schon auf dem neuen Stand'
grep -q 'run --rm migrate$' "$CALLS"
# Asked right after the migrations, so the login of a restore does not come
# back on the other engine either.
absent 'exec -T postgres psql'
absent 'up -d'
# And once more before the start: an engine swapped only then gets no
# container either.
: > "$CALLS"
rm -f "$CALLS.engine"
if out=$(DOCKER_IDS='erste erste erste zweite' OPENGEWERK_ADDRESS=http://127.0.0.1:23700 \
  sh "$work/docker/start.sh" < /dev/null 2>&1); then
  echo 'FEHLER: eine andere Engine erst vor dem Start startete die Anwendung'
  exit 1
fi
printf '%s' "$out" | grep -q 'eine andere Engine.*schon auf dem neuen Stand'
grep -q 'exec -T postgres psql' "$CALLS"
absent 'up -d'
: > "$CALLS"
rm -f "$CALLS.engine"
if out=$(DOCKER_ID='' OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null 2>&1); then
  echo 'FEHLER: eine Engine ohne Kennung bekam Container'
  exit 1
fi
printf '%s' "$out" | grep -q 'keine Kennung seiner Engine'
absent 'run --rm migrate'
rm -f "$CALLS.engine"
check 'Docker: dieselbe Engine vom ersten Blick bis zum Start'

# 16. The address start.sh names is the one the instance runs with (#996): the
# environment before the .env, and in the .env without the carriage return of
# a file from Windows. Quotes and comments setup.sh does not let through there.
: > "$CALLS"
out=$(TRUSTED_ORIGINS=https://umgebung.example.org sh "$work/docker/start.sh" < /dev/null 2>&1)
printf '%s' "$out" | grep -qF 'Im Browser: https://umgebung.example.org' || {
  echo 'FEHLER: start.sh nannte nicht die Adresse aus der Umgebung'
  printf '%s\n' "$out"
  exit 1
}
sed 's/^TRUSTED_ORIGINS=.*$/TRUSTED_ORIGINS=https:\/\/werkstatt.example.org\r/' \
  "$work/docker/.env" > "$work/docker/.env.windows"
mv "$work/docker/.env.windows" "$work/docker/.env"
: > "$CALLS"
out=$(sh "$work/docker/start.sh" < /dev/null 2>&1)
printf '%s' "$out" | grep -q 'Im Browser: https://werkstatt.example.org$' || {
  echo 'FEHLER: start.sh nannte die Adresse aus der .env nicht ohne Zeilenende aus Windows'
  printf '%s\n' "$out"
  exit 1
}
check 'Adresse im Browser: aus der Umgebung vor der .env, ohne Zeilenende aus Windows'

# A key for the backups from before those made to hold against a quantum
# computer is named at the start (#1404), a new one and none are not. The
# environment counts before the .env here too, as for the backup itself.
older='einen Schlüssel aus einer früheren Fassung'
backup_key() {
  sed "s/^BACKUP_AGE_RECIPIENT=.*\$/BACKUP_AGE_RECIPIENT=$1/" "$work/docker/.env" > "$work/docker/.env.key"
  mv "$work/docker/.env.key" "$work/docker/.env"
  grep -q "^BACKUP_AGE_RECIPIENT=" "$work/docker/.env"
}
starts_with_key() {
  : > "$CALLS"
  out=$(env "$@" sh "$work/docker/start.sh" < /dev/null 2>&1)
  printf '%s' "$out" | grep -q 'Im Browser: '
}
names_older_key() {
  printf '%s' "$out" | grep -qF "$older"
}
must_name_older_key() {
  names_older_key || {
    printf 'FEHLER: start.sh sagte nichts zu einem Schlüssel aus einer früheren Fassung, %s\n' "$1"
    printf '%s\n' "$out"
    exit 1
  }
}
backup_key age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p
starts_with_key A=1
must_name_older_key 'er steht in der .env'
starts_with_key BACKUP_AGE_RECIPIENT=age1pq1neu
if names_older_key; then
  echo 'FEHLER: start.sh las den Schlüssel aus der .env statt aus der Umgebung'
  exit 1
fi
for key in '"age1pq1neu"' age1tagpq1neu '' '"" # keiner' '${AGE_KEY}'; do
  backup_key "$key"
  starts_with_key A=1
  if names_older_key; then
    printf 'FEHLER: start.sh nannte einen alten Schlüssel, in der .env steht "%s"\n' "$key"
    exit 1
  fi
done
starts_with_key BACKUP_AGE_RECIPIENT=age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p
must_name_older_key 'er steht in der Umgebung'
starts_with_key 'BACKUP_AGE_RECIPIENT=ssh-ed25519 AAAA'
must_name_older_key 'er ist einer von ssh'
check 'Schlüssel der Sicherung: ein alter wird genannt, ein neuer und keiner nicht'

# 17. A version older than a service of compose.yaml has no image of it
# (#1115): the updater came with 0.9.0. The start refuses it before anything
# is pulled, built or migrated and says what to change, in the .env or in
# the environment; 0.9.0 itself starts.
cp "$source_dir/compose.yaml" "$work/docker/compose.yaml"
refused_version() {
  : > "$CALLS"
  if out=$(env "$@" OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null 2>&1); then
    printf 'FEHLER: start.sh startete mit %s\n' "$*"
    exit 1
  fi
  absent ' pull'
  absent ' build'
  absent ' run --rm migrate'
}
pin 0.8.0
refused_version
printf '%s' "$out" | grep -qF 'In der .env steht OPENGEWERK_VERSION=0.8.0. Zu dieser Fassung gibt es kein Abbild für den Dienst updater, den erst die Fassung 0.9.0 mitbringt. Ist die Zeile leer, werden die Abbilder aus dem Quelltext gebaut' || {
  printf 'FEHLER: start.sh sagte zu 0.8.0 in der .env:\n%s\n' "$out"
  exit 1
}
pin ''
refused_version OPENGEWERK_VERSION=0.8.9
printf '%s' "$out" | grep -qF 'In der Umgebung steht OPENGEWERK_VERSION=0.8.9.' || {
  printf 'FEHLER: start.sh sagte zu 0.8.9 in der Umgebung:\n%s\n' "$out"
  exit 1
}
printf '%s' "$out" | grep -qF '(unset OPENGEWERK_VERSION) werden die Abbilder aus dem Quelltext gebaut'
pin 0.9.1
refused_version OPENGEWERK_VERSION=0.8.0
printf '%s' "$out" | grep -qF '(unset OPENGEWERK_VERSION) gilt die Fassung 0.9.1 aus der .env' || {
  printf 'FEHLER: start.sh sagte zu 0.8.0 in der Umgebung und 0.9.1 in der .env:\n%s\n' "$out"
  exit 1
}
# A kit without digests, as the CI packs one: with nothing in the .env its
# own version holds after the unset, with "source" there the source.
sed 's/OPENGEWERK_VERSION:-source}/OPENGEWERK_VERSION:-0.10.0}/' "$source_dir/compose.yaml" > "$work/docker/compose.yaml"
pin ''
refused_version OPENGEWERK_VERSION=0.8.0
printf '%s' "$out" | grep -qF '(unset OPENGEWERK_VERSION) startet die Fassung 0.10.0 dieses Pakets'
pin source
refused_version OPENGEWERK_VERSION=0.8.0
printf '%s' "$out" | grep -qF '(unset OPENGEWERK_VERSION) werden die Abbilder aus dem Quelltext gebaut' || {
  printf 'FEHLER: start.sh sagte zu 0.8.0 in der Umgebung und source in der .env:\n%s\n' "$out"
  exit 1
}
cp "$source_dir/compose.yaml" "$work/docker/compose.yaml"
pin 0.9.0
start
pulled '0\.9\.0'
pin ''
check 'Fassung ohne Abbild eines Dienstes: abgelehnt mit dem Satz zur .env oder zur Umgebung, 0.9.0 startet'

# The move of a cluster of the version of PostgreSQL before (#1197): asked of
# the volume before the migration; with nothing to move nothing more, with a
# cluster of the version before the database stopped and both services run,
# in that order and before the migration; a move that fails, and a volume
# that cannot be read, stop the start before the migration.
moved() {
  awk '/\|compose -f .*compose.yaml stop --timeout 120 postgres$/ { stopped = NR }
       /\|compose -f .*compose.yaml --profile upgrade run --rm --no-deps postgres-previous$/ { programs = NR }
       /\|compose -f .*compose.yaml --profile upgrade run --rm --no-deps postgres-upgrade$/ { move = NR }
       /\|compose -f .*compose.yaml run --rm migrate$/ && !migrated { migrated = NR }
       END { exit !(stopped && stopped < programs && programs < move && move < migrated) }' "$CALLS"
}
pin ''
CLUSTER='' start
grep -q '|compose -f .*compose.yaml run --rm --no-deps -T --entrypoint sh postgres -c ' "$CALLS"
grep -q '|compose -f .*compose.yaml run --rm migrate$' "$CALLS"
absent 'run --rm --no-deps postgres-previous'
absent ' stop --timeout 120 postgres'
CLUSTER=older start
moved || {
  printf 'FEHLER: der Umzug lief nicht vor der Migration in dieser Reihenfolge:\n'
  cat "$CALLS"
  exit 1
}
: > "$CALLS"
if out=$(CLUSTER=older MOVE_FAILS=yes OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null 2>&1); then
  printf 'FEHLER: start.sh lief nach einem gescheiterten Umzug weiter\n'
  exit 1
fi
absent ' run --rm migrate'
# The database did not run before: it is not started again.
absent ' start postgres'
printf '%s' "$out" | grep -qF 'Der alte Cluster ist unverändert'
: > "$CALLS"
# It ran before: it runs again, on the version before.
if out=$(CLUSTER=older MOVE_FAILS=yes POSTGRES_RUNNING=abc123 OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null 2>&1); then
  printf 'FEHLER: start.sh lief nach einem gescheiterten Umzug weiter\n'
  exit 1
fi
absent ' run --rm migrate'
grep -q '|compose -f .*compose.yaml start postgres$' "$CALLS"
printf '%s' "$out" | grep -qF 'Die Datenbank läuft wieder auf der Fassung davor'
: > "$CALLS"
# Another start moves the cluster right now: the database stays stopped, even
# when it ran before this start asked.
if out=$(CLUSTER=older MOVE_FAILS=busy POSTGRES_RUNNING=abc123 OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null 2>&1); then
  printf 'FEHLER: start.sh lief weiter, obwohl ein anderer Start gerade umzieht\n'
  exit 1
fi
absent ' run --rm migrate'
absent ' start postgres'
printf '%s' "$out" | grep -qF 'Ein anderer Start zieht die Datenbank gerade um'
: > "$CALLS"
if CLUSTER=fails OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null > /dev/null 2>&1; then
  printf 'FEHLER: start.sh lief weiter, obwohl sich das Volume nicht lesen ließ\n'
  exit 1
fi
absent ' run --rm migrate'
: > "$CALLS"
# Another container still runs on the data: nothing moves, and the database
# that ran is started again.
if out=$(CLUSTER=older VOLUME_IN_USE=abc123 POSTGRES_RUNNING=def456 OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null 2>&1); then
  printf 'FEHLER: start.sh zog um, obwohl noch ein Container auf den Daten lief\n'
  exit 1
fi
absent 'run --rm --no-deps postgres-previous'
absent 'run --rm --no-deps postgres-upgrade'
absent ' run --rm migrate'
printf '%s' "$out" | grep -qF 'läuft noch ein anderer Container (abc123'
printf '%s' "$out" | grep -qF 'Die Datenbank läuft wieder auf der Fassung davor'
: > "$CALLS"
# Also on a volume without the labels of Compose, found by its name.
if out=$(CLUSTER=older VOLUME_LABELS=no VOLUME_IN_USE=abc123 OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null 2>&1); then
  printf 'FEHLER: start.sh zog um, obwohl auf einem Volume ohne Labels noch ein Container lief\n'
  exit 1
fi
absent 'run --rm --no-deps postgres-upgrade'
printf '%s' "$out" | grep -qF 'läuft noch ein anderer Container (abc123'
: > "$CALLS"
# Not found at all, or without the name of the instance: nothing moves.
for case in 'VOLUME_LABELS=no VOLUME_NAMED=no' 'CONFIG_FAILS=yes'; do
  if out=$(env $case CLUSTER=older OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null 2>&1); then
    printf 'FEHLER: start.sh zog um, ohne zu wissen, ob jemand auf den Daten läuft (%s)\n' "$case"
    exit 1
  fi
  absent 'run --rm --no-deps postgres-upgrade'
  : > "$CALLS"
done
# A list of the services that cannot be read is no list without the move:
# the start stops before it asks the volume or migrates.
if out=$(CLUSTER=older SERVICES_FAIL=yes OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null 2>&1); then
  printf 'FEHLER: start.sh lief weiter, obwohl sich die Dienste nicht lesen ließen\n'
  exit 1
fi
absent ' run --rm migrate'
absent ' stop --timeout 120 postgres'
printf '%s' "$out" | grep -qF 'Die Dienste der Instanz ließen sich nicht lesen'
: > "$CALLS"
# Not knowing whether the database runs, the start stops nothing: a move that
# then failed would leave down a database that ran.
if out=$(CLUSTER=older PS_FAILS=yes OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null 2>&1); then
  printf 'FEHLER: start.sh lief weiter, obwohl sich nicht lesen ließ, ob die Datenbank läuft\n'
  exit 1
fi
absent ' stop --timeout 120 postgres'
absent ' run --rm migrate'
printf '%s' "$out" | grep -qF 'Ob die Datenbank gerade läuft, ließ sich nicht lesen'
: > "$CALLS"
# The cluster before ran again after the move: nothing stops, nothing moves,
# nothing migrates.
if out=$(CLUSTER=diverged OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null 2>&1); then
  printf 'FEHLER: start.sh lief weiter, obwohl der Cluster davor nach dem Umzug noch einmal lief\n'
  exit 1
fi
absent ' run --rm migrate'
absent ' stop --timeout 120 postgres'
absent 'run --rm --no-deps postgres-upgrade'
printf '%s' "$out" | grep -qF 'nach dem Umzug noch einmal benutzt'
check 'Umzug der Datenbank: nur bei einem Cluster der Fassung davor, vor der Migration, ein gescheiterter hält den Start an'

# One start at a time for an installation (opengewerk#1197): while another
# holds the lock, a start ends at once and asks nothing. Only where the
# system has flock, as start.sh itself.
if command -v flock > /dev/null 2>&1; then
  lock="$work/docker/.start.lock"
  release="$work/release"
  : > "$CALLS"
  # Held until the test says so, not for a while: on a slow machine it would
  # be let go before the start below asks.
  (
    exec 9> "$lock"
    flock 9
    for _ in $(seq 600); do
      [ -e "$release" ] && break
      sleep 0.1
    done
  ) &
  holder=$!
  for _ in $(seq 50); do
    if ! flock -n "$lock" true; then
      break
    fi
    sleep 0.1
  done
  if out=$(CLUSTER=older OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null 2>&1); then
    : > "$release"
    printf 'FEHLER: start.sh lief neben einem anderen Start\n'
    exit 1
  fi
  : > "$release"
  wait "$holder"
  if [ -s "$CALLS" ]; then
    printf 'FEHLER: start.sh fragte neben einem anderen Start schon etwas:\n'
    cat "$CALLS"
    exit 1
  fi
  printf '%s' "$out" | grep -qF 'Für diese Instanz läuft gerade ein anderer Start'
  check 'Ein Start zur Zeit: neben einem anderen endet er, bevor er etwas fragt'

  # A lock the update from the office made as root is one this user may read
  # and not write: the start takes it all the same.
  chmod 444 "$lock"
  CLUSTER='' start
  chmod 644 "$lock"
  check 'Ein Start zur Zeit: auch mit einer Sperrdatei, die er nicht schreiben darf'
fi

# The directory holds a second start off as well, with flock or without, and
# a start that ends takes it along (opengewerk#1197): a start where flock is
# missing takes only the directory, and the two keep apart through it.
: > "$CALLS"
mkdir "$work/docker/.start.lock.d"
if out=$(CLUSTER=older OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null 2>&1); then
  printf 'FEHLER: start.sh lief neben einem anderen Start\n'
  exit 1
fi
if [ -s "$CALLS" ] || [ ! -d "$work/docker/.start.lock.d" ]; then
  printf 'FEHLER: start.sh fragte neben einem anderen Start etwas oder nahm dessen Sperre weg\n'
  exit 1
fi
printf '%s' "$out" | grep -qF 'rm -r'
rmdir "$work/docker/.start.lock.d"
CLUSTER='' start
if [ -d "$work/docker/.start.lock.d" ]; then
  printf 'FEHLER: start.sh ließ seine Sperre liegen\n'
  exit 1
fi
check 'Ein Start zur Zeit: auch über ein Verzeichnis, das der Start wieder mitnimmt'

# Where there is flock, the directory a start with flock left behind, killed
# hard as the update in a stopped container, holds no later start up: it is
# marked, and the start that holds flock now replaces it. The update starts
# as root, and the owner may not write in a directory it made: here one this
# user may not write in either.
if command -v flock > /dev/null 2>&1; then
  # A real start, killed while it waits on Docker, so that the pair it leaves
  # is the one start.sh makes, with the times the clock gave it.
  go="$work/go"
  rm -f "$go"
  CLUSTER='' HANG_UNTIL="$go" OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null > /dev/null 2>&1 &
  killed=$!
  for _ in $(seq 100); do
    [ -e "$work/docker/.start.lock.flock" ] && break
    sleep 0.1
  done
  kill -9 "$killed"
  wait "$killed" 2> /dev/null || true
  # Its call to Docker still holds flock; let it go, and wait until it has.
  : > "$go"
  # BusyBox has no flock -w.
  for _ in $(seq 100); do
    flock -n "$work/docker/.start.lock" true && break
    sleep 0.1
  done
  if [ ! -d "$work/docker/.start.lock.d" ] || [ ! -e "$work/docker/.start.lock.flock" ]; then
    printf 'FEHLER: der abgebrochene Start ließ kein Paar aus Sperre und Kennzeichen liegen\n'
    exit 1
  fi
  chmod 555 "$work/docker/.start.lock.d"
  CLUSTER='' start
  if [ -e "$work/docker/.start.lock.d" ] || [ -e "$work/docker/.start.lock.flock" ]; then
    printf 'FEHLER: start.sh ließ die ersetzte Sperre liegen\n'
    exit 1
  fi
  check 'Ein Start zur Zeit: die Sperre eines abgebrochenen Starts mit flock hält keinen auf'

  # A mark left alone, as when somebody removed only the directory, and then
  # the directory of another start: newer than the mark, it is not the one
  # the mark was set for, and it stays.
  : > "$work/docker/.start.lock.flock"
  sleep 1.1
  mkdir "$work/docker/.start.lock.d"
  if out=$(CLUSTER='' OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null 2>&1); then
    printf 'FEHLER: start.sh nahm einem anderen Start seine Sperre\n'
    exit 1
  fi
  if [ ! -d "$work/docker/.start.lock.d" ]; then
    printf 'FEHLER: start.sh entfernte die Sperre eines anderen Starts\n'
    exit 1
  fi
  printf '%s' "$out" | grep -qF '.start.lock.flock'
  rm -rf "$work/docker/.start.lock.d" "$work/docker/.start.lock.flock"
  check 'Ein Start zur Zeit: ein liegen gebliebenes Kennzeichen nimmt keinem anderen Start die Sperre'

  # As old as the mark, which a clock of coarse ticks gives a directory made
  # in the same tick: not the mark's for sure, so it stays.
  : > "$work/docker/.start.lock.flock"
  mkdir "$work/docker/.start.lock.d"
  touch -r "$work/docker/.start.lock.flock" "$work/docker/.start.lock.d"
  if CLUSTER='' OPENGEWERK_ADDRESS=http://127.0.0.1:23700 sh "$work/docker/start.sh" < /dev/null > /dev/null 2>&1; then
    printf 'FEHLER: start.sh nahm eine Sperre gleichen Alters wie das Kennzeichen\n'
    exit 1
  fi
  if [ ! -d "$work/docker/.start.lock.d" ]; then
    printf 'FEHLER: start.sh entfernte eine Sperre gleichen Alters wie das Kennzeichen\n'
    exit 1
  fi
  rm -rf "$work/docker/.start.lock.d" "$work/docker/.start.lock.flock"
  check 'Ein Start zur Zeit: eine Sperre gleichen Alters wie das Kennzeichen bleibt'
fi

echo 'Startskript: alles in Ordnung.'
