FROM node:22-bookworm-slim
WORKDIR /app
COPY --chown=node:node server.js index.html app.js geography.json ./
RUN mkdir -p /data && chown node:node /data
USER node
ENV ATLAS_HOST=0.0.0.0 ATLAS_PORT=8765 ATLAS_DB=/data/atlas.sqlite
EXPOSE 8765
VOLUME ["/data"]
CMD ["node", "server.js"]