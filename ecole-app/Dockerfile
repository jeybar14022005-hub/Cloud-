FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
RUN apk add --no-cache su-exec
COPY package*.json ./
RUN npm ci --omit=dev || (apk add --no-cache --virtual .build-deps python3 make g++ && npm ci --omit=dev && apk del .build-deps)
COPY server.js ./
COPY src ./src
COPY public ./public
COPY scripts/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh \
  && mkdir -p data uploads \
  && chown -R node:node /app
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s CMD sh -c 'wget -qO- "http://127.0.0.1:${PORT:-3000}/healthz" || exit 1'
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "src/server.js"]
