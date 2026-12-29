#!/bin/sh
# Checks the templates for a reverse proxy in proxy/ the way the two servers
# read them, for the CI and for anybody who changes one: nginx -t and
# httpd -t, each with the oldest release a supported distribution still ships
# and with the newest, with the modules the template asks for and a
# certificate made here at the path certbot puts it under. The newest of each
# is started as well and asked for the key exchange that holds against a quantum
# computer (#1405). Another application runs it against its own templates:
# sh test-proxy.sh <folder>.
#
# Prints what it checks and stops at the first thing that is wrong.
set -eu

source_dir=$(cd "$(dirname "$0")" && pwd)
templates=$(cd "${1:-$source_dir/proxy}" && pwd)

# The oldest are those of Ubuntu 22.04, the newest the current releases, each
# with the digest of its index, so that a tag pushed again changes nothing here.
nginx_images='nginx:1.18.0-alpine@sha256:93baf2ec1bfefd04d29eb070900dd5d79b0f79863653453397e55a5b663a6cb1
nginx:1.31.7-alpine@sha256:892bb2152464f0c5d8972593a5f5afaf8054552580b699d95f8ff4af08c2d33d'
httpd_images='httpd:2.4.52-alpine@sha256:c7b8040505e2e63eafc82d37148b687ff488bf6d25fc24c8bf01d71f5b457531
httpd:2.4.69-alpine@sha256:3440c39d8d6f54fa9ad2549e5a60c19ddd435faadc29c1ad28aa795f71888889'

work=$(mktemp -d)
server=''
trap 'if [ -n "$server" ]; then docker rm -f "$server" > /dev/null 2>&1; fi; rm -rf "$work" "$work.log"' EXIT

check() {
  printf 'check: %s\n' "$1"
}

fail() {
  printf 'FEHLER: %s\n' "$1" >&2
  exit 1
}

for template in nginx.conf apache.conf; do
  test -f "$templates/$template" || fail "$templates/$template fehlt"
done

# The name comes out of the templates, so that the certificate stands where
# they look for it, and both have to look in the same place.
names=$(sed -n 's#.*/etc/letsencrypt/live/\([^/]*\)/.*#\1#p' \
  "$templates/nginx.conf" "$templates/apache.conf" | sort -u)
[ -n "$names" ] || fail 'keine Vorlage nennt ein Zertifikat unter /etc/letsencrypt/live/'
[ "$(printf '%s\n' "$names" | wc -l)" -eq 1 ] ||
  fail "die Vorlagen nennen verschiedene Zertifikate: $(printf '%s ' $names)"
name=$names

# The application sets its security headers itself; a second one from the
# proxy is wrong, not stricter (docs/betrieb.md, Reverse Proxy).
if grep -n 'add_header' "$templates/nginx.conf"; then
  fail 'nginx.conf setzt einen Header in der Antwort'
fi
if grep -nE '^[[:space:]]*Header[[:space:]]' "$templates/apache.conf"; then
  fail 'apache.conf setzt einen Header in der Antwort'
fi
check 'keine Vorlage setzt einen Header in der Antwort'
# A file of an import from DATANORM has up to 200 MB (#1155), and both
# templates of this application let it through at its route; behind 2 MB
# everywhere else, a catalogue got 413 from the proxy before the application
# saw it. Only for the templates here: another application has no such route.
# Whole conditions, the negation included, and the limit of nginx inside the
# block of the route, so that a template that turns one of them round fails.
# And what else takes a file of up to 25 MB outside of /files/ (#1385): that
# every such route is among them, route-coverage.test.ts of the server holds.
if [ $# -eq 0 ]; then
  import_path='suppliers/[^/]+/imports/files/[0-9a-f]{64}$'
  grep -A2 -F 'location ~ "^/(bank/statements|received-invoices|incoming-invoices/[^/]+/file)$" {' \
    "$templates/nginx.conf" | grep -qF 'client_max_body_size 50m;' ||
    fail 'nginx.conf lässt Kontoauszüge, E-Rechnungen und Belege nicht in ihrem Block bis 50 MB durch'
  grep -A2 -F "location ~ \"^/$import_path\" {" "$templates/nginx.conf" |
    grep -qF 'client_max_body_size 200m;' ||
    fail 'nginx.conf lässt die Dateien eines Imports nicht in ihrem Block bis 200 MB durch'
  for condition in \
    "%{HTTP:Content-Length} -gt 2097152 && ! %{REQUEST_URI} =~ m#^/(files/|sync\$|bank/statements\$|received-invoices\$|incoming-invoices/[^/]+/file\$|$import_path)#" \
    "%{HTTP:Content-Length} -gt 52428800 && ! %{REQUEST_URI} =~ m#^/$import_path#" \
    '%{HTTP:Content-Length} -gt 209715200'; do
    grep -qF "RewriteCond expr \"$condition\"" "$templates/apache.conf" ||
      fail "apache.conf hat die Bedingung nicht: $condition"
  done
  check 'beide Vorlagen lassen eine Datei eines Imports bis 200 MB und die übrigen bis 50 MB durch'
fi

# The line over which the server says at once that something changed (#1460):
# each template hands its words on without collecting them, and in Apache before
# the line for everything else, which would otherwise take it.
if [ $# -eq 0 ]; then
  grep -A1 -F 'location = /sync/changes {' "$templates/nginx.conf" |
    grep -qF 'proxy_buffering off;' ||
    fail 'nginx.conf reicht die offene Leitung nicht ungepuffert weiter'
  first=$(grep -E '^[[:space:]]*ProxyPass[[:space:]]' "$templates/apache.conf" | head -n 1)
  printf '%s\n' "$first" | grep -qE '/sync/changes http://.*/sync/changes flushpackets=on$' ||
    fail 'apache.conf reicht die offene Leitung nicht als Erstes und ungepuffert weiter'
  check 'beide Vorlagen reichen die offene Leitung ungepuffert weiter'
fi

mkdir -p "$work/letsencrypt/live/$name"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=$name" \
  -keyout "$work/letsencrypt/live/$name/privkey.pem" \
  -out "$work/letsencrypt/live/$name/fullchain.pem" 2> /dev/null
cp "$templates/nginx.conf" "$templates/apache.conf" "$work/"

# Everything goes into the container on its standard input, as a tar stream,
# so that nothing depends on how a folder of the host is mounted. The image is
# pulled first and on its own: what docker run prints while pulling would land
# in the output that is read below.
run() {
  image=$1
  script=$2
  docker pull -q "$image" > /dev/null
  tar -C "$work" -cf - . | docker run -i --rm --pull never "$image" sh -c "$script" 2>&1
}

nginx_setup='
    set -e
    mkdir -p /tmp/in /etc/letsencrypt /var/www/html
    tar -x -C /tmp/in
    cp -R /tmp/in/letsencrypt/live /etc/letsencrypt/
    cp /tmp/in/nginx.conf /etc/nginx/conf.d/proxy.conf
'
httpd_setup='
    set -e
    mkdir -p /tmp/in /etc/letsencrypt /var/www/html
    tar -x -C /tmp/in
    cp -R /tmp/in/letsencrypt/live /etc/letsencrypt/
    cp /tmp/in/apache.conf conf/extra/proxy.conf
    for module in ssl proxy proxy_http headers rewrite; do
      sed -i "s|^#\(LoadModule ${module}_module \)|\1|" conf/httpd.conf
    done
    printf "%s\n" "ServerName localhost" "Listen 443" "Include conf/extra/proxy.conf" >> conf/httpd.conf
'

for image in $nginx_images; do
  out=$(run "$image" "$nginx_setup nginx -t") || {
    printf '%s\n' "$out"
    fail "nginx -t mit ${image%@*}"
  }
  printf '%s\n' "$out"
  # A warning, a deprecated directive among them, fails as well: the next
  # release may refuse what this one only warns about.
  if printf '%s\n' "$out" | grep -q '\[warn\]'; then
    fail "nginx -t mit ${image%@*} warnt"
  fi
  check "nginx -t mit ${image%@*}"
done

for image in $httpd_images; do
  out=$(run "$image" "$httpd_setup httpd -t") || {
    printf '%s\n' "$out"
    fail "httpd -t mit ${image%@*}"
  }
  printf '%s\n' "$out"
  # Anything besides the verdict is a warning about the template: the base
  # configuration above is quiet on its own.
  if [ "$out" != 'Syntax OK' ]; then
    fail "httpd -t mit ${image%@*} meldet mehr als Syntax OK"
  fi
  check "httpd -t mit ${image%@*}"
done

# What a browser agrees on with a server set up this way (#1405): from OpenSSL
# 3.5 on both take the exchange that holds against a quantum computer as well by
# themselves, X25519MLKEM768. A template that names the groups itself would lose
# it without anybody noticing. Asked with the curl of the newest nginx, which
# offers what its OpenSSL offers, from inside the network of the server: only the
# handshake counts, there is no application behind the proxy here.
client=$(printf '%s\n' "$nginx_images" | tail -n 1)
agrees() {
  image=$1
  script=$2
  server=$(docker create -i --pull never "$image" sh -c "$script")
  tar -C "$work" -cf - . | docker start -i "$server" > "$work.log" 2>&1 &
  used=''
  tries=0
  while [ -z "$used" ] && [ "$tries" -lt 30 ]; do
    tries=$((tries + 1))
    sleep 1
    used=$(docker run --rm --pull never --network "container:$server" "$client" \
      curl -skv --max-time 5 --resolve "$name:443:127.0.0.1" -o /dev/null "https://$name/" 2>&1 |
      sed -n 's/^\* SSL connection using //p') || used=''
  done
  docker rm -f "$server" > /dev/null 2>&1
  server=''
  wait || true
  case $used in
  *X25519MLKEM768*) ;;
  *)
    cat "$work.log"
    fail "${image%@*} einigt sich nicht auf X25519MLKEM768: ${used:-keine Verbindung}"
    ;;
  esac
  rm -f "$work.log"
  check "${image%@*} einigt sich auf X25519MLKEM768"
}
agrees "$client" "$nginx_setup exec nginx -g 'daemon off;'"
agrees "$(printf '%s\n' "$httpd_images" | tail -n 1)" "$httpd_setup exec httpd -DFOREGROUND"
