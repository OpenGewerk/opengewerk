#!/bin/sh
# Starts the image's own /init, and ends the container once clamd ends.
#
# /init starts freshclam and clamd in the background and then waits forever
# with "tail -f /dev/null". If clamd ends, say because Docker ended it at the
# memory limit of the service, the container would go on running without a
# scanner, and "restart: unless-stopped" would never start it again; if
# freshclam ends, it would go on with signatures that never get newer. This
# watches both and ends with an error instead, so that Docker starts it again.

/init &
init=$!

trap 'kill "$init" 2>/dev/null; exit 0' TERM INT

# clamd starts once freshclam has signatures, which on the first start takes
# a while; /init ending before that is a start that failed. Its socket stays
# once it started, also when it ended before this looked: then it is over.
while ! pidof clamd > /dev/null 2>&1; do
  if ! kill -0 "$init" 2>/dev/null; then
    wait "$init"
    exit 1
  fi

  if [ -S /tmp/clamd.sock ] || [ -S /run/clamav/clamd.sock ]; then
    break
  fi

  sleep 1
done

while pidof clamd > /dev/null 2>&1 && pidof freshclam > /dev/null 2>&1; do
  sleep 5
done

echo 'clamd or freshclam ended; the container ends, so that Docker starts it again.' >&2
kill "$init" 2>/dev/null
exit 1
