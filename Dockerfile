FROM node:22-slim
WORKDIR /app
COPY package.json server.js ./
COPY public ./public
ENV PORT=3000 DB_PATH=/data/expenses.db
VOLUME /data
EXPOSE 3000
CMD ["node", "server.js"]
