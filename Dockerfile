FROM node:22-slim

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4313 \
    DB_FILE=/data/thirteen.sqlite3

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY Thirteen.html manifest.json sw.js favicon.ico ./
COPY icons ./icons
COPY shared ./shared
COPY server ./server

RUN groupadd --system thirteen && \
    useradd --system --gid thirteen --home-dir /app thirteen && \
    mkdir -p /data && \
    chown -R thirteen:thirteen /app /data

VOLUME /data
USER thirteen

EXPOSE 4313

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "--experimental-sqlite", "server/src/index.js"]
