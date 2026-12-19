FROM node:22-bookworm-slim
WORKDIR /app
COPY --chown=node:node server.js container-init.js ./
COPY --chown=node:node docs ./docs
RUN mkdir -p /data && chown node:node /data && chmod 700 /data
ENV NODE_ENV=production ATLAS_HOST=0.0.0.0 ATLAS_DB=/data/atlas.sqlite
EXPOSE 8765
VOLUME ["/data"]
CMD ["node","-r","./container-init.js","server.js"]
