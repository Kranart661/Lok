FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts=false && npm cache clean --force && npm i -g tsx@4
COPY src ./src
COPY db ./db
COPY scripts ./scripts
COPY web ./web
USER node
EXPOSE 3000
CMD ["tsx", "src/server.ts"]
