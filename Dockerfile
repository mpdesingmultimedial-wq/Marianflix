FROM node:20-alpine
WORKDIR /app
COPY package.json ./
COPY . .
ENV NODE_ENV=production
ENV PORT=7860
EXPOSE 7860
CMD ["node", "server.js"]
