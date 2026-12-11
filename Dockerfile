# Arow hub runtime: the same Pterodactyl Node 20 base the hub already runs on (user "container", uid 988),
# plus the pieces a real headful Chrome needs: Xvfb, the X keyboard compiler and the Chrome shared libraries.
FROM ghcr.io/pterodactyl/yolks:nodejs_20

USER root
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      xvfb x11-xkb-utils xauth \
      libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libatspi2.0-0 libcups2 \
      libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libxext6 libxshmfence1 \
      libgbm1 libpango-1.0-0 libcairo2 libasound2 libxss1 libxtst6 \
      fonts-liberation fonts-noto-color-emoji ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# sanity check at build time: if either binary is missing the build fails here, not at runtime
RUN test -x /usr/bin/Xvfb && test -x /usr/bin/xkbcomp

USER container
WORKDIR /home/container
