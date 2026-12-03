# The service for updates (#1093): the Docker CLI with Compose, to start an
# update beside the stack and run start.sh in it, and cosign, to check the
# signature of the kit before anything of it is unpacked. Both bases are
# named by their digest, like every other here.
FROM ghcr.io/sigstore/cosign/cosign:v3.1.6@sha256:7d08ec40d6f6fd9ced81a498c367ee6d4dd90d73218f58a791f78661bdbef769 AS cosign

FROM docker:29.10.1-cli@sha256:4e60c31615e83523afbb59773b25d055c0da9edcd5f80a4c6a6eebad49de1a25

# curl for GitHub, jq for every file that comes in or goes out, GNU tar for
# the listing of a kit, coreutils for sort -V, stat -c and date -d. And the
# two folders of its volumes, so that a volume created for this service first
# has them as the application needs them: the requests belong to the user of
# the application image, node with ID 1000, and only it writes there.
RUN apk add --no-cache coreutils curl jq tar \
  && mkdir -p /var/lib/opengewerk/update-status /var/lib/opengewerk/update-requests \
  && chown 1000:1000 /var/lib/opengewerk/update-requests

COPY --from=cosign /ko-app/cosign /usr/local/bin/cosign
COPY --chmod=755 common.sh updater.sh update.sh /usr/local/bin/

# The image of docker:cli starts its own entrypoint, which would take the
# command for arguments of docker.
ENTRYPOINT []
CMD ["updater.sh"]
