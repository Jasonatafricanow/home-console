# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# Path prefix behind the fnOS app gateway, e.g. /app/piweb; empty serves at the root.
ARG PI_WEB_BASE_PATH=""
ENV PI_WEB_BASE_PATH=$PI_WEB_BASE_PATH
RUN npm run build

FROM node:22-bookworm-slim AS runtime
ARG PI_WEB_BASE_PATH=""
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOME=/home/node PORT=30141 HOSTNAME=0.0.0.0 PI_WEB_BASE_PATH=$PI_WEB_BASE_PATH
# git rewrites the workspace's checkpoint history when artifacts are deleted (lib/checkpoint-purge.ts).
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /home/node/.pi-web && chown node:node /home/node/.pi-web
WORKDIR /app
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
USER node
EXPOSE 30141
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "const b=(process.env.PI_WEB_BASE_PATH||'').replace(/\\/+$/,'');fetch(`http://127.0.0.1:${process.env.PORT}${b}/login`,{redirect:'manual'}).then(r=>process.exit((r.status>=200&&r.status<400)||r.status===401?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "-e", "const h=(process.env.HOSTNAME||'').trim().toLowerCase().replace(/^\\[|\\]$/g,'');const lb=!h||h==='localhost'||h==='::1'||h==='0:0:0:0:0:0:0:1'||/^127(\\.\\d{1,3}){3}$/.test(h);const g=String(process.env.PI_WEB_GATEWAY_TOKEN||'').trim();if(!lb&&!process.env.PI_WEB_PASSWORD&&g.length<32){console.error('Refusing non-loopback bind without PI_WEB_PASSWORD or 32+ char PI_WEB_GATEWAY_TOKEN');process.exit(1)}require('./server.js')"]
