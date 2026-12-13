FROM node:20-alpine
WORKDIR /srv
COPY server ./server
COPY app/www ./app/www
ENV WWW_DIR=/srv/app/www
ENV PORT=3000
EXPOSE 3000
CMD ["node", "server/server.js"]
