ARG BUILD_FROM
FROM $BUILD_FROM

# Systémové Chromium (web je Blazor Server – bez prohlížeče to nejde) + Node.js
RUN apk add --no-cache nodejs npm chromium nss freetype harfbuzz ttf-freefont ca-certificates

ENV CHROMIUM_PATH=/usr/bin/chromium-browser \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    NODE_ENV=production

WORKDIR /app
COPY app/package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY app/ ./

ARG BUILD_VERSION
ENV BUILD_VERSION=${BUILD_VERSION}

# with-contenv předá procesu proměnné prostředí (cesta k Chromiu, časové pásmo z HA)
CMD ["/command/with-contenv", "node", "/app/main.mjs"]
