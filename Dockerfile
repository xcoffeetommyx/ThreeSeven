FROM node:22-slim

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4377 \
    DB_FILE=/data/three-seven.sqlite3

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY ThreeSeven.html manifest.json sw.js favicon.ico ./
COPY icons ./icons
COPY assets ./assets
COPY shared ./shared
COPY server ./server

RUN groupadd --system threeseven && \
    useradd --system --gid threeseven --home-dir /app threeseven && \
    mkdir -p /data && \
    chown -R threeseven:threeseven /app /data

VOLUME /data
USER threeseven

EXPOSE 4377

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "--experimental-sqlite", "server/src/index.js"]
