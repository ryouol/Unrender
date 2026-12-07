FROM python:3.11.16-slim-trixie@sha256:d1e9ca7c4e78d1e8ecadb5d44bfc8e956e7a65b659a9950f569f243d72b326d0 AS builder

ENV PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /build

COPY requirements-build.lock pyproject.toml README.md LICENSE THIRD_PARTY_NOTICES.md ./
RUN python -m pip install --no-cache-dir --require-hashes -r requirements-build.lock

COPY unrender ./unrender
RUN python -m build --wheel --no-isolation --outdir /dist

FROM python:3.11.16-slim-trixie@sha256:d1e9ca7c4e78d1e8ecadb5d44bfc8e956e7a65b659a9950f569f243d72b326d0 AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    UNRENDER_DATA_DIR=/data \
    UNRENDER_HOST=0.0.0.0 \
    PORT=8000

WORKDIR /app

# Disable retries while bootstrapping the inherited APT security update.
# Exact package versions fail closed if unavailable.
RUN apt-get -o Acquire::Retries=0 update \
    && apt-get -o Acquire::Retries=0 install --yes --no-install-recommends \
       apt=3.0.4 \
       ca-certificates=20250419+deb13u1 \
       gzip=1.13-1+deb13u1 \
       libapt-pkg7.0=3.0.4 \
       libc-bin=2.41-12+deb13u5 \
       libc6=2.41-12+deb13u5 \
       liblzma5=5.8.1-1+deb13u2 \
       libpcre2-8-0=10.46-1~deb13u3 \
       libsqlite3-0=3.46.1-7+deb13u2 \
       libssl3t64=3.5.10-1~deb13u1 \
       libzstd1=1.5.7+dfsg-1+deb13u1 \
       login.defs=1:4.17.4-2+deb13u1 \
       openssl=3.5.10-1~deb13u1 \
       openssl-provider-legacy=3.5.10-1~deb13u1 \
       passwd=1:4.17.4-2+deb13u1 \
       perl-base=5.40.1-6+deb13u1 \
       zlib1g=1:1.3.dfsg+really1.3.1-1+deb13u1 \
    && rm -rf /var/lib/apt/lists/*

RUN groupadd --gid 10001 unrender \
    && useradd --uid 10001 --gid 10001 --create-home --shell /bin/sh unrender \
    && mkdir -p /data /home/unrender/.ssh \
    && chown unrender:unrender /home/unrender/.ssh \
    && chmod 0700 /home/unrender/.ssh \
    && chown unrender:unrender /data \
    && chmod 0700 /data

COPY requirements-app.lock ./
RUN python -m pip install --no-cache-dir --require-hashes -r requirements-app.lock

COPY --from=builder /dist/unrender-*.whl /tmp/unrender-wheel/
RUN set -eu; \
    set -- /tmp/unrender-wheel/unrender-*.whl; \
    [ "$#" -eq 1 ]; \
    [ -f "$1" ]; \
    python -m pip install --no-cache-dir --no-deps "$1"; \
    rm -r /tmp/unrender-wheel; \
    python -m pip check; \
    python -m pip uninstall --yes pip setuptools; \
    find /usr -xdev -type f -perm /6000 -exec chmod a-s {} +

USER unrender
EXPOSE 8000
VOLUME ["/data"]

HEALTHCHECK --interval=10s --timeout=5s --start-period=5s --retries=3 \
  CMD ["unrender-healthcheck"]

CMD ["unrender-serve"]
