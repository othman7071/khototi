FROM node:22-alpine
WORKDIR /app
COPY targets.json.gz worker.js ./
EXPOSE 8080
CMD ["node", "worker.js"]
