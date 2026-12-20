# lalla filter compositor — always-on container (Hugging Face Spaces / Fly.io / VPS).
# Same core as Vercel: server/handler.js, HD frames from assets/filters, node + sharp.
FROM node:20-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=7860
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server/handler.js server/geo.js server/config.json ./server/
COPY api ./api
COPY src/catalog.json src/geo.json ./src/
COPY assets/filters ./assets/filters
EXPOSE 7860
CMD ["node", "server/server.js"]
