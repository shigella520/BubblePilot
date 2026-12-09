FROM python:3.12-slim@sha256:a0f57064cbdcd6285fa45f51237ab0b35ea8ebaed06a1f5973e89e19dfb86704 AS sqlite-builder
RUN sed -i "s|http://deb.debian.org|https://deb.debian.org|g" /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::Retries=0 update \
    && apt-get -o Acquire::Retries=0 install -y --only-upgrade apt libapt-pkg7.0 libzstd1 libssl3t64 openssl openssl-provider-legacy libc6 libc-bin \
    && apt-get install -y --no-install-recommends gcc make libc6-dev ca-certificates
# Official SQLite release; SHA-256 pinned after verifying the publisher's SHA3-256.
ADD --checksum=sha256:926ef8d3eab93fbf6e06011901273eec076b25594a4e1cdadd50c987f4f6d64e https://www.sqlite.org/2026/sqlite-autoconf-3540100.tar.gz /tmp/sqlite.tar.gz
RUN mkdir /tmp/sqlite && tar -xzf /tmp/sqlite.tar.gz -C /tmp/sqlite --strip-components=1 \
    && cd /tmp/sqlite && ./configure --prefix=/usr --libdir=/usr/lib/$(gcc -dumpmachine) --disable-readline --disable-static --disable-static-shell --enable-fts5 \
    && make -j2 && make DESTDIR=/opt/sqlite install \
    && rm -rf /opt/sqlite/usr/include /opt/sqlite/usr/share /opt/sqlite/usr/lib/*/pkgconfig \
    && mkdir -p /opt/sqlite/DEBIAN \
    && printf '%s\n' 'Package: bubblepilot-sqlite' 'Version: 3.54.1-1' \
       "Architecture: $(dpkg --print-architecture)" 'Maintainer: BubblePilot' \
       'Depends: libc6 (>= 2.38)' 'Provides: libsqlite3-0 (= 3.54.1), sqlite3 (= 3.54.1)' \
       'Conflicts: libsqlite3-0, sqlite3' 'Replaces: libsqlite3-0, sqlite3' \
       'Description: SQLite 3.54.1 official upstream build for BubblePilot' \
       > /opt/sqlite/DEBIAN/control \
    && dpkg-deb --build /opt/sqlite /opt/bubblepilot-sqlite.deb


# Official zlib 1.4 release; digest matches GitHub release asset metadata.
ADD --checksum=sha256:02dd159783677a749c04adbdd02b55b8a2bcc7e054f51b76b549199a916ad584 https://github.com/madler/zlib/releases/download/v1.4/zlib-1.4.tar.gz /tmp/zlib.tar.gz
RUN mkdir /tmp/zlib && tar -xzf /tmp/zlib.tar.gz -C /tmp/zlib --strip-components=1 \
    && cd /tmp/zlib && ./configure --prefix=/usr --libdir=/usr/lib/$(gcc -dumpmachine) \
    && make -j2 && make check && make DESTDIR=/opt/zlib install \
    && rm -rf /opt/zlib/usr/include /opt/zlib/usr/share /opt/zlib/usr/lib/*/pkgconfig /opt/zlib/usr/lib/*/libz.a \
    && mkdir -p /opt/zlib/DEBIAN \
    && printf '%s\n' 'Package: bubblepilot-zlib' 'Version: 1:1.4-1' \
       "Architecture: $(dpkg --print-architecture)" 'Maintainer: BubblePilot' \
       'Depends: libc6 (>= 2.38)' 'Provides: zlib1g (= 1:1.4)' \
       'Conflicts: zlib1g' 'Replaces: zlib1g' \
       'Description: zlib 1.4 official upstream build for BubblePilot' \
       > /opt/zlib/DEBIAN/control \
    && dpkg-deb --build /opt/zlib /opt/bubblepilot-zlib.deb

# MIT 1.22.3 fixes the November 2026 Kerberos advisories; source signature verified.
FROM sqlite-builder AS krb5-builder
RUN apt-get install -y --no-install-recommends comerr-dev libssl-dev libkeyutils-dev bison pkg-config
ADD --checksum=sha256:fe90af8441ad9fa9b064b8e53077cefb782a96f8a68276b031dc54af1789ff0b https://kerberos.org/dist/krb5/1.22/krb5-1.22.3.tar.gz /tmp/krb5.tar.gz
RUN mkdir /tmp/krb5 && tar -xzf /tmp/krb5.tar.gz -C /tmp/krb5 --strip-components=1 \
    && cd /tmp/krb5/src \
    && ./configure --prefix=/usr --libdir=/usr/lib/$(gcc -dumpmachine) --sysconfdir=/etc --localstatedir=/var --with-system-et --disable-static --disable-rpath \
    && make -j2 \
    && make -C tests/asn.1 check && make -C lib/crypto/crypto_tests check \
    && make DESTDIR=/opt/krb5-install install \
    && mkdir -p /opt/krb5/DEBIAN /opt/krb5/usr/lib/$(gcc -dumpmachine) \
    && for library in libgssapi_krb5 libkrb5 libk5crypto libkrb5support; do \
       cp -a /opt/krb5-install/usr/lib/$(gcc -dumpmachine)/$library.so.* /opt/krb5/usr/lib/$(gcc -dumpmachine)/; done \
    && printf '%s\n' 'Package: bubblepilot-krb5' 'Version: 1.22.3-1' \
       "Architecture: $(dpkg --print-architecture)" 'Maintainer: BubblePilot' \
       'Depends: libc6 (>= 2.38), libcom-err2, libkeyutils1, libssl3t64' \
       'Provides: libgssapi-krb5-2 (= 1.22.3), libkrb5-3 (= 1.22.3), libk5crypto3 (= 1.22.3), libkrb5support0 (= 1.22.3)' \
       'Conflicts: libgssapi-krb5-2, libkrb5-3, libk5crypto3, libkrb5support0' \
       'Replaces: libgssapi-krb5-2, libkrb5-3, libk5crypto3, libkrb5support0' \
       'Description: MIT Kerberos 1.22.3 runtime libraries for BubblePilot' \
       > /opt/krb5/DEBIAN/control \
    && dpkg-deb --build /opt/krb5 /opt/bubblepilot-krb5.deb

FROM python:3.12-slim@sha256:a0f57064cbdcd6285fa45f51237ab0b35ea8ebaed06a1f5973e89e19dfb86704
ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 \
    OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 NUMEXPR_NUM_THREADS=1 \
    XDG_CACHE_HOME=/tmp/cache PIP_CACHE_DIR=/tmp/pip-cache
COPY --from=sqlite-builder /opt/bubblepilot-sqlite.deb /tmp/bubblepilot-sqlite.deb
COPY --from=sqlite-builder /opt/bubblepilot-zlib.deb /tmp/bubblepilot-zlib.deb
COPY --from=krb5-builder /opt/bubblepilot-krb5.deb /tmp/bubblepilot-krb5.deb
# dpkg itself needs libz while replacing the distribution package.
COPY --from=sqlite-builder /opt/zlib/usr/lib/ /tmp/zlib-bootstrap/
RUN sed -i "s|http://deb.debian.org|https://deb.debian.org|g" /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::Retries=0 update \
    && apt-get -o Acquire::Retries=0 install -y --only-upgrade apt libapt-pkg7.0 libzstd1 libssl3t64 openssl openssl-provider-legacy libc6 libc-bin \
    && export LD_LIBRARY_PATH="$(dirname "$(find /tmp/zlib-bootstrap -name libz.so.1 -print -quit)")" \
    && apt-get install -y --no-install-recommends \
    bash coreutils findutils grep sed ripgrep jq ca-certificates \
    iputils-ping iproute2 netcat-openbsd tar gzip zip unzip xz-utils file \
    diffutils patch procps /tmp/bubblepilot-sqlite.deb /tmp/bubblepilot-zlib.deb /tmp/bubblepilot-krb5.deb \
    && mkdir -p /opt/bubblepilot \
    && dpkg-query -W > /opt/bubblepilot/system-packages.tsv \
    && unset LD_LIBRARY_PATH \
    && rm -rf /var/lib/apt/lists/* /tmp/bubblepilot-sqlite.deb /tmp/bubblepilot-zlib.deb /tmp/bubblepilot-krb5.deb /tmp/zlib-bootstrap
# The package replaces the old library while satisfying liblastlog2 dependencies.
RUN ldconfig && python -c "import zlib; assert zlib.ZLIB_RUNTIME_VERSION == '1.4'" \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' apt)" ge 3.0.4 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libzstd1)" ge 1.5.7+dfsg-1+deb13u1 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libssl3t64)" ge 3.5.9-1~deb13u1 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libc6)" ge 2.41-12+deb13u6 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libc-bin)" ge 2.41-12+deb13u6 \
    && python -c "import sqlite3; assert sqlite3.sqlite_version == '3.54.1'" \
    && sqlite3 --version > /opt/bubblepilot/sqlite-version.txt
COPY plugins/opensandbox/runtime/requirements.lock /opt/bubblepilot/requirements.lock
RUN pip install --no-cache-dir --require-hashes --only-binary=:all: -r /opt/bubblepilot/requirements.lock \
    && pip check && pip freeze --all > /opt/bubblepilot/python-packages.txt
COPY plugins/opensandbox/runtime/capabilities.json /opt/bubblepilot/capabilities.json
ADD --checksum=sha256:3c1d52850a78bc4ed0e9d05605b53ad21bb5313184f14bf72515d29cb98cda10 https://github.com/linebender/resvg/releases/download/v0.45.1/resvg-linux-x86_64.tar.gz /tmp/resvg.tar.gz
RUN test "$(dpkg --print-architecture)" = amd64 && tar -xzf /tmp/resvg.tar.gz -C /usr/local/bin && rm /tmp/resvg.tar.gz && resvg --version
ADD --checksum=sha256:2c76254f6fc379fddfce0a7e84fb5385bb135d3e399294f6eeb6680d0365b74b https://raw.githubusercontent.com/notofonts/noto-cjk/Serif2.003/Sans/OTF/SimplifiedChinese/NotoSansCJKsc-Regular.otf /usr/share/fonts/opentype/noto/NotoSansCJKsc-Regular.otf
COPY plugins/opensandbox/runtime/licenses/ /opt/bubblepilot/licenses/
COPY --chmod=0555 plugins/opensandbox/runtime/render-svg.py /usr/local/bin/bp-render-svg
WORKDIR /workspace
CMD ["sleep", "infinity"]
