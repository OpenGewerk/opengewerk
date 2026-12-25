#!/bin/sh
# Starts an instance: the first time, every time after, and after an update.
#
# First the engine (#985): Docker Engine 28.3.3 or newer, the context held for
# the whole run, and the same engine from this check to the start, asked again
# before each step that starts containers and right after the migrations.
# Below it nothing is pulled, built or set up, and no .env is made.
#
# Then the .env, through setup.sh: on the first start every secret is made
# and the address asked for, later only what a newer version brought is
# added. No value is printed, only names.
#
# Then the images (#155). In a release kit the version stands in compose.yaml,
# and the signed images of that release are pulled; a checkout of the source
# has "source" there and builds them. A version in the .env wins over both,
# except over a kit that names its images with their digest (#687): that one
# starts its own version, and checks their signature before it pulls them.
#
# Then the migration on its own, and only after it the containers. That is the
# order docs/betrieb.md explains under "Aktualisieren": `docker compose up -d`
# alone replaces the running application before the migration has even
# started, and a migration that fails leaves the instance standing still
# instead of answering on the state before.
#
# What the application is called and how its variables begin come from
# application.env beside the .env (opengewerk-haustechnik#14). The script is
# the foundation's; another application runs it against its own folder by
# naming it in APPLICATION_DIRECTORY, which the setup script beside this one
# reads from the environment as well.

set -eu

scripts=$(cd "$(dirname "$0")" && pwd)
here=${APPLICATION_DIRECTORY:-$scripts}

if [ ! -f "$here/application.env" ]; then
  printf 'In %s fehlt application.env mit den Namen der Anwendung.\n' "$here" >&2
  exit 1
fi

# shellcheck source=application.env
. "$here/application.env"

say() {
  printf '%s: %s\n' "$APPLICATION_NAME" "$*"
}

fail() {
  printf '%s: %s\n' "$APPLICATION_NAME" "$*" >&2
  exit 1
}

# One start at a time for an installation (opengewerk#1197): a second one
# would ask the volume while the first moves the cluster, and stop the
# database the first is moving or migrating. Held until this script ends,
# also when it is killed, so none is left behind. Opened for writing where this
# user may, since NFS locks only a descriptor open for writing; for reading
# where not: the update from the office starts as root, and a file it made is
# one the owner of the installation may read but not write.
if command -v flock > /dev/null 2>&1; then
  [ -e "$here/.start.lock" ] || : > "$here/.start.lock"
  if [ -w "$here/.start.lock" ]; then
    exec 9<> "$here/.start.lock"
  else
    exec 9< "$here/.start.lock"
  fi
  flock -n 9 ||
    fail 'Für diese Instanz läuft gerade ein anderer Start. Dieser ändert nichts; ist der andere durch, läuft die Instanz.'
  flocked=yes
fi

# A directory as well, with flock or without: mkdir makes it or finds it in
# one step. Without flock, as in Git Bash or on macOS, it is the only lock,
# and beside flock it keeps such a start and this one apart. It goes when
# this script ends, also on Ctrl+C. A start with flock marks it: one killed
# hard, as the update from the office when its container is stopped, leaves
# a marked directory behind, and the next start that holds flock knows that
# no start with flock runs and replaces it. A directory without the mark
# belongs to a start without flock, and the next start says how to remove it.
# The mark lies beside the directory, not in it, and the directory stays
# empty: one the update made as root is then one the owner may still remove,
# as the folder it lies in is theirs. Going, and replacing, the mark goes
# first, so that a start that stops in between leaves a directory without
# one, which holds the next start up. A mark can still be left alone, when
# somebody removes only the directory. A start with flock dates its
# directory back before it sets its mark, as the clock of the kernel gives
# both the same time otherwise; so only a mark newer than the directory
# belongs to it. One as old as the mark could be another start's, made in the
# same tick of the clock, and stays: the start says how to remove it. Only a directory that is there is replaced: while it
# is, no other start makes one, and a start without flock that makes its own
# after it went finds the mkdir below refused. A mark without a directory is
# only taken away, never the directory a start makes meanwhile.
lockdir="$here/.start.lock.d"
lockmark="$here/.start.lock.flock"
if [ -n "${flocked:-}" ] && [ -e "$lockmark" ]; then
  if [ -d "$lockdir" ] && [ "$lockmark" -nt "$lockdir" ]; then
    rm -f "$lockmark"
    rm -rf "$lockdir"
  elif ! [ -e "$lockdir" ]; then
    rm -f "$lockmark"
  fi
fi
if ! mkdir "$lockdir" 2> /dev/null; then
  fail "Für diese Instanz läuft gerade ein anderer Start, oder ein abgebrochener hat seine Sperre hinterlassen. Dieser ändert nichts. Läuft sicher keiner mehr: rm -rf \"$lockdir\" \"$lockmark\", dann noch einmal starten."
fi
if [ -n "${flocked:-}" ]; then
  trap 'rm -f "$lockmark"; rm -rf "$lockdir"' EXIT
  trap 'exit 1' INT TERM HUP
  touch -t 200001010000 "$lockdir"
  : > "$lockmark"
else
  trap 'rm -rf "$lockdir"' EXIT
  trap 'exit 1' INT TERM HUP
fi

# The prefix goes into the name of a variable that is read with eval below,
# so it is held to what a name of a variable may be and nothing more.
case "$APPLICATION_PREFIX" in
  '' | [!A-Z]* | *[!A-Z0-9_]*)
    fail 'APPLICATION_PREFIX in application.env ist kein Präfix für Variablen: nur Großbuchstaben, Ziffern und Unterstriche.'
    ;;
esac

command -v docker >/dev/null 2>&1 ||
  fail "Docker fehlt auf dieser Maschine. $APPLICATION_NAME läuft in Docker: https://docs.docker.com/engine/install/"

docker compose version >/dev/null 2>&1 ||
  fail 'Docker Compose fehlt. Es gehört zu jeder aktuellen Docker-Installation und heißt "docker compose", ohne Bindestrich.'

# The application is published on 127.0.0.1 only, behind a reverse proxy with
# TLS (#985). Docker before 28.0.0 lets machines on the same network reach such
# a port anyway, and 28.2.0 to 28.3.2 open it again when firewalld reloads
# (CVE-2025-54388): a machine next door would get past the proxy. A version
# that cannot be read as numbers counts as too old.
minimum_docker='28.3.3'

# The engine checked is the one everything below talks to: the context in use
# now, fixed for this run, so that a "docker context use" in another shell
# meanwhile changes nothing. DOCKER_HOST, when set, names the engine already.
# A CLI before 23.0 knows no "context show"; then the version below still
# speaks first, and only one that would do stops for want of a context.
no_context=''
if [ -z "${DOCKER_HOST:-}" ] && [ -z "${DOCKER_CONTEXT:-}" ]; then
  DOCKER_CONTEXT=$(docker context show 2>/dev/null) || DOCKER_CONTEXT=''
  if [ -n "$DOCKER_CONTEXT" ]; then
    export DOCKER_CONTEXT
  else
    unset DOCKER_CONTEXT
    no_context=yes
  fi
fi

# The version of the engine, held against the minimum, and the engine itself
# by its ID. Asked here, again right before each step that starts containers
# and right after the migrations: a context whose endpoint was changed meanwhile, under the same
# name, is caught there, whether the other engine is too old or not, since
# its database never saw the migrations of this run. engine_note is said
# after each sentence once the migrations have run.
engine_note=''
engine_id=''
engine_new_enough() {
# Version and ID from one answer, so that both are of the same engine.
engine=$(docker info --format '{{.ServerVersion}}|{{.ID}}' 2>/dev/null) ||
  fail "Docker antwortet nicht. Läuft der Docker-Dienst, und darf dieser Benutzer ihn ansprechen?$engine_note"
docker_version=${engine%%|*}
case "$engine" in
  *'|'*) current_id=${engine#*|} ;;
  *) current_id='' ;;
esac

docker_too_old=$(printf '%s\n' "$docker_version" | awk -F. -v minimum="$minimum_docker" '
  { original = $0 }
  # The whole of it first: three numbers, and after the third at most what a
  # distribution or a pre-release adds behind a sign. 28.3.3.dev is none.
  original !~ /^[0-9]+\.[0-9]+\.[0-9]+([-+~][0-9A-Za-z.+~-]*)?$/ { print "yes"; exit }
  function number(field) { return field ~ /^[0-9]+$/ ? field + 0 : -1 }
  {
    split(minimum, least, ".")
    # All three parts readable first, then compared: 28.4.dev and 28garbage.4.0
    # are no versions. Only the third may carry what a distribution or a
    # pre-release adds (28.3.3+ds1, 28.3.3-rc.1, 28.3.3~rc1), and only after
    # a sign.
    patch = $3
    sub(/[-+~].*$/, "", patch)
    $3 = patch
    for (i = 1; i <= 3; i++) {
      if (number($i) < 0) { print "yes"; exit }
    }
    for (i = 1; i <= 3; i++) {
      have = number($i)
      if (have != least[i] + 0) { print (have < least[i] + 0 ? "yes" : "no"); exit }
    }
    # The minimum itself, but a pre-release of it (28.3.3-rc.1, or 28.3.3~rc1
    # in a Debian package), comes before the release that has the fix.
    print (original ~ /^[0-9]+\.[0-9]+\.[0-9]+[-~]/ ? "yes" : "no")
    exit
  }')

if [ "$docker_too_old" != 'no' ]; then
  fail "Docker meldet die Fassung \"$docker_version\", $APPLICATION_NAME braucht Docker Engine ab $minimum_docker. Vor 28.0.0 erreichen Rechner im selben Netz Ports, die nur auf 127.0.0.1 veröffentlicht sind, und 28.2.0 bis 28.3.2 öffnen sie nach einem Neuladen von firewalld wieder (CVE-2025-54388); beides führt am Proxy mit TLS vorbei. Docker aktualisieren: https://docs.docker.com/engine/install/$engine_note"
fi

if [ -z "$current_id" ]; then
  fail "Docker nennt keine Kennung seiner Engine (docker info), an der sich prüfen ließe, dass der ganze Lauf mit derselben spricht.$engine_note"
elif [ -z "$engine_id" ]; then
  engine_id=$current_id
elif [ "$current_id" != "$engine_id" ]; then
  fail "Hinter dem Kontext steht jetzt eine andere Engine als zu Beginn dieses Laufs. Auf ihr startet $APPLICATION_NAME nicht, denn ihre Datenbank hat die Migrationen dieses Laufs nicht gesehen.$engine_note"
fi
}
engine_new_enough

if [ -n "$no_context" ]; then
  fail 'Docker nennt keinen Kontext, an dem sich die Engine für diesen Lauf festhalten ließe, obwohl die Engine antwortet. Das kommt von einer Docker-CLI vor 23.0: sie aktualisieren oder die Engine mit DOCKER_CONTEXT oder DOCKER_HOST ausdrücklich wählen.'
fi

sh "$scripts/setup.sh"

compose() {
  docker compose -f "$here/compose.yaml" "$@"
}

# The version that runs, read the way Docker Compose reads it: from the
# environment, else from the .env, else the default in compose.yaml. A value
# edited by hand may carry a comment, quotes or, from Windows, a carriage
# return, none of which belongs to a version. Under the C locale, as setup.sh
# checks the line: under UTF-8 sed would not take a comment as a whole that
# holds a byte from another encoding, and a part of it would stay behind.
version_variable="${APPLICATION_PREFIX}_VERSION"
eval "pinned=\${${version_variable}:-}"
pinned_in_environment=$pinned
# The line of the .env as well when the environment wins: what is said about
# a version from the environment names what holds without it (#1115).
pinned_in_file=$(LC_ALL=C sed -n "s/^${version_variable}=//p" "$here/.env" | head -n 1 |
  LC_ALL=C sed 's/[[:space:]]#.*//' | LC_ALL=C tr -d "\r\"' ")

if [ -z "$pinned" ]; then
  pinned=$pinned_in_file
fi

shipped=$(sed -n "s/.*${version_variable}:-\([^}]*\)}.*/\1/p" "$here/compose.yaml" | head -n 1)

# The images a kit names with their digest (#687): the release wrote them as
# "<image>:<version>@sha256:..." with kit-images.sh, and only those are this
# application's. The renderer carries a digest as well, under a tag of its own.
signed=$(sed -n "s/^[[:space:]]*image:[[:space:]]*\([^[:space:]]*:${shipped}@sha256:[0-9a-f]\{64\}\).*/\1/p" "$here/compose.yaml" | sort -u)

if [ -n "$signed" ]; then
  # A kit with digests starts its own version and no other, its images being
  # these bytes. A version in the .env is for a checkout.
  if [ -n "$pinned_in_environment" ] && [ "$pinned" != "$shipped" ]; then
    say "In der Umgebung steht ${version_variable}=${pinned}. Dieses Paket ist die Fassung ${shipped} und nennt seine Abbilder mit Digest, die Variable gilt nur für einen Checkout und kann weg."
  elif [ -n "$pinned" ] && [ "$pinned" != "$shipped" ]; then
    say "In der .env steht ${version_variable}=${pinned}. Dieses Paket ist die Fassung ${shipped} und nennt seine Abbilder mit Digest, die Zeile gilt nur für einen Checkout und kann weg."
  fi
  version=$shipped
else
  version=${pinned:-$shipped}
fi

# A version from the .env or the environment that is older than a service of
# this compose.yaml has no image of that service (#1115): the release
# workflow builds it from the version that brought the service, which the
# service names under x-since. Docker Compose would either not pull it, which
# reads like a network that is down, or build it from the source under the
# tag of the old version. A kit with digests starts its own version, which
# has an image of each of its services, and is not asked.
if [ -z "$signed" ] && [ -n "$pinned" ] && [ "$version" = "$pinned" ]; then
  case "$version" in
    [0-9]*.[0-9]*.[0-9]*)
      newer=$(awk -v version="$version" '
        function later(a, b,   x, y, i) {
          split(a, x, ".")
          split(b, y, ".")
          for (i = 1; i <= 3; i++) if (x[i] + 0 != y[i] + 0) return x[i] + 0 > y[i] + 0
          return 0
        }
        /^services:/ { inside = 1; next }
        /^[^[:space:]#]/ { inside = 0 }
        inside && /^  [a-z][a-z0-9-]*:[[:space:]]*$/ { service = $1; sub(/:$/, "", service) }
        inside && /^    x-since:/ {
          since = $2
          gsub(/["\047]/, "", since)
          if (later(since, version)) { print service " " since; exit }
        }' "$here/compose.yaml")
      if [ -n "$newer" ]; then
        service=${newer% *}
        since=${newer#* }
        case "$shipped" in
          '' | latest | source) without='werden die Abbilder aus dem Quelltext gebaut' ;;
          *) without="startet die Fassung $shipped dieses Pakets" ;;
        esac
        if [ -n "$pinned_in_environment" ]; then
          # Without the variable the line of the .env holds: a version it
          # names, the source it names, or with nothing in it what the folder
          # brings.
          case "$pinned_in_file" in
            '') ;;
            latest | source) without='werden die Abbilder aus dem Quelltext gebaut' ;;
            *) without="gilt die Fassung $pinned_in_file aus der .env" ;;
          esac
          fail "In der Umgebung steht ${version_variable}=${version}. Zu dieser Fassung gibt es kein Abbild für den Dienst $service, den erst die Fassung $since mitbringt. Ohne die Variable (unset ${version_variable}) $without, sonst eine Fassung ab $since setzen. Geholt und gestartet wird nichts, eine laufende Instanz arbeitet unverändert weiter."
        fi
        fail "In der .env steht ${version_variable}=${version}. Zu dieser Fassung gibt es kein Abbild für den Dienst $service, den erst die Fassung $since mitbringt. Ist die Zeile leer, $without, sonst eine Fassung ab $since eintragen. Geholt und gestartet wird nichts, eine laufende Instanz arbeitet unverändert weiter."
      fi
      ;;
  esac
fi

# That the images of a kit are the ones the release workflow of this
# application built and signed, keyless through Sigstore (#687). With cosign
# on the machine a signature that does not hold stops the start before
# anything is pulled; without it the start says how to check by hand. COSIGN
# names another cosign than the one on the PATH.
verify_signatures() {
  [ -n "${APPLICATION_REPOSITORY:-}" ] ||
    fail 'In application.env fehlt APPLICATION_REPOSITORY, ohne sie lässt sich die Signatur der Abbilder nicht prüfen.'

  identity="https://github.com/${APPLICATION_REPOSITORY}/.github/workflows/release.yml@refs/tags/v${version}"
  issuer=https://token.actions.githubusercontent.com
  cosign=${COSIGN:-cosign}

  if command -v "$cosign" >/dev/null 2>&1; then
    for image in $signed; do
      if ! answer=$("$cosign" verify --certificate-identity "$identity" --certificate-oidc-issuer "$issuer" "$image" 2>&1); then
        printf '%s\n' "$answer" >&2
        fail "Die Signatur von $image ließ sich nicht bestätigen, das Abbild stammt nicht sicher aus dem Release der Fassung $version. Geholt und gestartet wird nichts, eine laufende Instanz arbeitet unverändert weiter."
      fi
    done
    say 'Die Signaturen der Abbilder sind geprüft.'
  else
    say 'cosign fehlt auf dieser Maschine, die Signaturen der Abbilder sind nicht geprüft. Von Hand, je Abbild:'
    for image in $signed; do
      say "  cosign verify --certificate-identity $identity --certificate-oidc-issuer $issuer $image"
    done
  fi
}

case "$version" in
  '' | latest | source)
    say 'Die Abbilder werden aus dem Quelltext gebaut.'
    # The backup along with the application: the service that backs up every
    # night would otherwise keep the image of the first start. And the
    # service for updates, where the application has one (#1093).
    built='migrate backup-schedule'
    if compose config --services 2>/dev/null | grep -qx updater; then
      built="$built updater"
    fi
    # shellcheck disable=SC2086
    compose build $built ||
      fail 'Die Abbilder ließen sich nicht bauen, der Grund steht darüber. Eine laufende Instanz arbeitet unverändert weiter.'
    ;;
  *)
    export "$version_variable=$version"
    if [ -n "$signed" ]; then
      verify_signatures
      say "Fassung $version: die signierten Abbilder werden geholt."
    else
      # A checkout with a version in the .env names its images by tag alone,
      # and nothing here checks what the tag stands for: only a kit carries
      # the digests a signature is checked against (#1114).
      say "Fassung $version: die Abbilder werden nach ihrem Tag geholt. Ihre Signatur prüft nur der Start aus einem Paket eines Releases, nicht ein Checkout."
    fi
    compose pull --policy missing ||
      fail "Die Abbilder der Fassung $version ließen sich nicht holen, der Grund steht darüber. Gebraucht werden eine Verbindung zu ghcr.io und Docker Compose ab 2.22. Eine laufende Instanz arbeitet unverändert weiter."
    ;;
esac

engine_new_enough

# A cluster of the version of PostgreSQL before is moved onto the current one
# before the database starts (opengewerk#1197): the image of a new major
# version that finds only the cluster of an older one does not start, and
# with it neither does the instance. Asked of the volume through the service
# of the database without starting it, and only where the application has the
# service for the move. The cluster before stays as it was; it is the way back.
# Did the cluster before run again after the move, on that way back, the moved
# one lacks what was written since, and nothing starts on it.
# A list that could not be read stops the start: taken for one without the
# service, a cluster of the version before would go to the migration unmoved.
services=$(compose --profile upgrade config --services) ||
  fail 'Die Dienste der Instanz ließen sich nicht lesen, der Grund steht darüber. Eine laufende Instanz arbeitet unverändert weiter.'
if printf '%s\n' "$services" | tr -d '\r' | grep -qx postgres-upgrade; then
  # shellcheck disable=SC2016
  pending=$(compose run --rm --no-deps -T --entrypoint sh postgres -c 'new=/var/lib/postgresql/$PG_MAJOR; if [ -f "$new/docker/PG_VERSION" ]; then if [ -f "$new/moved-from" ]; then read -r major sum < "$new/moved-from"; control=/var/lib/postgresql/$major/docker/global/pg_control; [ -f "$control" ] && [ "$(cksum < "$control")" != "$sum" ] && echo diverged; fi; exit 0; fi; for cluster in /var/lib/postgresql/*/docker; do [ -f "$cluster/PG_VERSION" ] && echo older && exit 0; done; exit 0') ||
    fail 'Welche Fassung von PostgreSQL die Daten haben, ließ sich nicht lesen, der Grund steht darüber. Eine laufende Instanz arbeitet unverändert weiter.'

  if [ "$(printf '%s' "$pending" | tr -d '\r')" = diverged ]; then
    fail 'Der Cluster der Fassung von PostgreSQL davor wurde nach dem Umzug noch einmal benutzt, etwa auf dem Weg zurück, und dem umgezogenen fehlt, was seitdem geschrieben wurde. Die Instanz startet deshalb nicht auf ihm, eine laufende arbeitet unverändert weiter. Wie es weitergeht, steht in docs/betrieb.md unter "Eine neue Hauptfassung von PostgreSQL".'
  fi

  if [ "$(printf '%s' "$pending" | tr -d '\r')" = older ]; then
    # Whether the database runs now, on the version before: a move that fails
    # starts it again, so that a running instance goes on as it was.
    # Not knowing it stops here, before anything is stopped: a move that then
    # fails would leave a database down that ran.
    running=$(compose ps --status running --quiet postgres) ||
      fail 'Ob die Datenbank gerade läuft, ließ sich nicht lesen, der Grund steht darüber. Umgezogen ist nichts.'
    move_failed() {
      if [ -n "$running" ] && compose start postgres > /dev/null 2>&1; then
        fail "$1 Die Datenbank läuft wieder auf der Fassung davor, eine laufende Instanz arbeitet unverändert weiter."
      fi
      fail "$1 Mit dem Paket der Fassung davor startet die Instanz wie vorher."
    }

    say 'Die Datenbank zieht auf eine neue Fassung von PostgreSQL um. Dafür hält sie an, bis die Instanz wieder läuft.'
    # With time for a clean shutdown: one cut short leaves a cluster the move
    # has to bring to an end first.
    compose stop --timeout 120 postgres ||
      fail 'Die Datenbank ließ sich für den Umzug nicht anhalten, der Grund steht darüber. Umgezogen ist nichts.'
    # Nothing else may run on the cluster: the move brings one that was not
    # shut down cleanly to an end by starting it once, and a second server on
    # the same files, from another container, would break them. The volume of
    # the database as Compose names it, by the labels it gave it, or by the
    # name it gives one it did not make. It is there: the question above found
    # a cluster in it. Not found, nothing is known about it, and nothing moves.
    config=$(compose config) ||
      move_failed 'Der Name der Instanz ließ sich nicht lesen, der Grund steht darüber. Umgezogen ist nichts.'
    project=$(printf '%s\n' "$config" | sed -n 's/^name:[[:space:]]*//p' | head -n 1)
    [ -n "$project" ] ||
      move_failed 'Der Name der Instanz ließ sich nicht lesen. Umgezogen ist nichts.'
    volume=$(docker volume ls --quiet --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.volume=database) ||
      move_failed 'Das Volume der Datenbank ließ sich nicht finden, der Grund steht darüber. Umgezogen ist nichts.'
    if [ -z "$volume" ] && docker volume inspect "${project}_database" > /dev/null 2>&1; then
      volume="${project}_database"
    fi
    [ -n "$volume" ] ||
      move_failed "Das Volume der Datenbank ließ sich nicht finden, weder über die Angaben von Compose noch als ${project}_database. Umgezogen ist nichts."
    users=$(docker ps --quiet --filter "volume=$volume") ||
      move_failed 'Ob noch ein Container die Daten benutzt, ließ sich nicht lesen, der Grund steht darüber. Umgezogen ist nichts.'
    if [ -n "$users" ]; then
      move_failed "Auf den Daten der Datenbank läuft noch ein anderer Container ($(printf '%s' "$users" | tr '\n' ' ')). Umgezogen ist nichts; ist er beendet, noch einmal starten."
    fi
    compose --profile upgrade run --rm --no-deps postgres-previous ||
      move_failed 'Die Programme der Fassung davor ließen sich nicht bereitstellen, der Grund steht darüber. Umgezogen ist nichts.'
    compose --profile upgrade run --rm --no-deps postgres-upgrade || {
      status=$?
      # Another start moves the cluster right now and has stopped the
      # database for it; started again here, it would run beside that move.
      if [ "$status" = 75 ]; then
        fail 'Ein anderer Start zieht die Datenbank gerade um. Dieser fasst sie nicht an und endet hier; ist der andere durch, läuft die Instanz mit ihm.'
      fi
      move_failed 'Der Umzug der Datenbank ist gescheitert, der Grund steht darüber. Der alte Cluster ist unverändert.'
    }
    engine_new_enough
  fi
fi

say 'Die Datenbank wird eingerichtet oder auf den neuen Stand gebracht.'
compose run --rm migrate ||
  fail 'Die Migration ist gescheitert, der Grund steht darüber. Eine laufende Instanz arbeitet unverändert weiter, die Datenbank steht auf dem Stand davor.'
# The update from the office reads this sentence: from here on, a start that
# stops has a migrated database behind it (opengewerk#1106).
say 'Die Datenbank steht auf dem neuen Stand.'

# Asked again right after the migrations, before the login comes back below:
# an engine swapped meanwhile would get it without having seen them.
engine_note=' Die Datenbank steht schon auf dem neuen Stand; ein neuer Lauf von sh docker/start.sh mit derselben Fassung startet die Dienste, sobald Docker passt.'
engine_new_enough

# After a restore of a backup from an earlier version, restore.sh leaves the
# application locked, with a note on its role, so that it does not work on a
# schema older than itself (#988). The migrations have run now, and the login
# comes back. A role without the note stays as it is: one locked by a restore
# that did not go through waits for the next one, and the start ends below.
unlock_after_restore() {
  compose exec -T postgres psql --username postgres --dbname postgres --quiet --no-psqlrc \
    --set ON_ERROR_STOP=1 > /dev/null <<'SQL'
DO $$
BEGIN
  IF pg_catalog.shobj_description(
    (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'opengewerk_app'), 'pg_authid'
  ) = 'restored, waiting for migrations' THEN
    ALTER ROLE opengewerk_app LOGIN;
    COMMENT ON ROLE opengewerk_app IS NULL;
  END IF;
END
$$;
SQL
}
unlock_after_restore ||
  fail 'Nach dem Zurückspielen ließ sich der Anwendung die Anmeldung nicht zurückgeben, der Grund steht darüber.'

# A role still locked now carries no note (#1012). Then a restore is under
# way, or one did not go through after it had replaced the database, or one
# could not give the login back at its end. Started now, the application
# could not sign in, and the nightly backup would take that database together
# with a file store that may be only partly back, as the newest archive, the
# one restore.sh latest takes. So neither is started, and the message of the
# restore says what to do. The migrations have run on that database by now,
# which does no harm: a restore that goes through replaces it as a whole.
locked=$(compose exec -T postgres psql --username postgres --dbname postgres --quiet --no-psqlrc \
  --tuples-only --no-align --set ON_ERROR_STOP=1 \
  --command "select not rolcanlogin from pg_catalog.pg_roles where rolname = 'opengewerk_app'") ||
  fail 'Ob die Anwendung ausgesperrt ist, ließ sich nicht prüfen, der Grund steht darüber. Gestartet wird nichts.'
if [ "$(printf '%s' "$locked" | tr -d '\r')" = t ]; then
  fail 'Die Anwendung ist ausgesperrt. Ein Rückspielen läuft gerade, ist nicht durchgelaufen oder konnte ihr am Ende die Anmeldung nicht zurückgeben; was zu tun ist, steht in seiner Meldung. Lief es nicht durch, erst eine Sicherung ganz zurückspielen und dann wieder sh docker/start.sh. Bis dahin starten weder die Anwendung noch die nächtliche Sicherung, damit kein halber Stand zur neuesten Sicherung wird.'
fi

engine_new_enough
say "$APPLICATION_NAME startet."
compose up -d --wait --wait-timeout 300 ||
  fail "$APPLICATION_NAME ist nicht gestartet. Warum, zeigt: docker compose -f docker/compose.yaml logs app"

# The address the instance runs with, read the way setup.sh reads it and
# Docker Compose takes it: from the environment when it is exported there,
# else from its one line in the .env (#996), which setup.sh holds to the
# addresses alone, without a carriage return. The first of a list.
if printenv TRUSTED_ORIGINS >/dev/null 2>&1; then
  address=$(printenv TRUSTED_ORIGINS | cut -d, -f1)
else
  address=$(sed -n 's/^TRUSTED_ORIGINS=//p' "$here/.env" | tr -d '\r' | cut -d, -f1)
fi
say "$APPLICATION_NAME läuft. Im Browser: $address"

# A key for the backups from before those made to hold against a quantum
# computer keeps working, so the one who runs the instance hears of it here
# (#1404). Read as the address above; without a key there is nothing to renew.
# The two kinds of new ones are those backup.sh knows. A value that points at
# another variable is put in by Docker Compose alone, so nothing is said of it.
if printenv BACKUP_AGE_RECIPIENT >/dev/null 2>&1; then
  recipient=$(printenv BACKUP_AGE_RECIPIENT)
else
  recipient=$(sed -n 's/^BACKUP_AGE_RECIPIENT=//p' "$here/.env" | tail -n 1 | tr -d "\r\"' ")
fi

case $recipient in
'' | age1pq1* | age1tagpq1* | *'$'*) ;;
*)
  say 'Die Sicherungen gehen noch an einen Schlüssel aus einer früheren Fassung. Ein künftiger Quantencomputer könnte sie lesen. Ein neues Paar macht "age-keygen -pq", wie, steht in docker/.env.example bei BACKUP_AGE_RECIPIENT. Den alten privaten Schlüssel aufheben, solange es Sicherungen gibt, die ihn brauchen.'
  ;;
esac

# An instance nobody has set up yet asks for the setup code on its first
# screen (#215). Said here is where it is and never what it is: the code
# stands in the .env and nowhere else, not in this output and not in a log.
# Asked from inside the application container, which has node, so that this
# machine needs neither curl nor wget; a question without an answer, as on a
# closed instance, costs the sentence and nothing more.
needed=$(compose exec -T app node -e 'fetch(`http://127.0.0.1:${process.env.PORT}/setup`).then((answer) => answer.json()).then((body) => console.log(body.needed === true), () => console.log(false))' 2>/dev/null | tr -d '\r') || needed=''

if [ "$needed" = true ]; then
  say 'Die Instanz ist noch leer. Die Einrichtung im Browser fragt nach dem Einrichtungscode, er steht in docker/.env unter SETUP_CODE. Am besten gleich einrichten.'
fi
