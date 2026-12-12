FROM node:22-slim

WORKDIR /app

COPY package.json bun.lock* ./
RUN npm install

COPY server.ts tsconfig.json vite.config.ts firebase-applet-config.json ./
COPY server ./server
COPY src ./src
COPY public ./public
COPY index.html ./

RUN npm run build && npm prune --omit=dev && npm install --no-save tsx

ENV NODE_ENV=production
ENV PORT=8080

EXPOSE 8080

CMD ["npx", "tsx", "server.ts"]
