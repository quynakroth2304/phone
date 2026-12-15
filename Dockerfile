FROM node:24-slim

WORKDIR /app

COPY worker ./worker
COPY local ./local
COPY local/run.mjs ./local/run.mjs
COPY local/release.json ./local/release.json

RUN mkdir -p /app/local-data

ENV BIND_HOST=0.0.0.0
ENV PORT=10000

EXPOSE 10000

CMD ["node", "local/run.mjs"]
