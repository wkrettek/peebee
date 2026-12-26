# Peebee in a container. tools/image.sh builds it from the archive, and docs/container.md says how to run it.
FROM debian:13-slim
# ffmpeg, and what it needs for graphics chips by Intel and AMD (26 MB). curl sends reports from the apps, and ca-certificates says whom to trust when it or a plugin asks a website. The lists of packages don't stay in the image.
RUN --mount=type=tmpfs,target=/var/lib/apt/lists --mount=type=tmpfs,target=/var/cache/apt --mount=type=tmpfs,target=/var/log \
    apt-get update -qq \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends ffmpeg curl ca-certificates intel-media-va-driver mesa-va-drivers >/dev/null \
 && install -d -m 700 -o 1000 -g 1000 /data
# A private umask on the build machine must not lock the server out of its own files.
COPY --chown=root:root --chmod=0755 peebee /opt/peebee/
COPY --chown=root:root --chmod=0644 VERSION LICENSE /opt/peebee/
COPY --chown=root:root web /opt/peebee/web
RUN chmod -R a+rX /opt/peebee/web
# The first person on most computers at home. --user picks another.
USER 1000:1000
VOLUME /data
EXPOSE 8096
ENTRYPOINT ["/opt/peebee/peebee", "--data", "/data", "--web", "/opt/peebee/web", "--public"]
