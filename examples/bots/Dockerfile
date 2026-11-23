# Runs gemini-pulse.mjs on a server. Build from the zend-appkit folder:
#   docker build -f examples/bots/Dockerfile -t pulsebot .
#   docker run -d --restart unless-stopped --name pulsebot \
#     -e ZEND_BOT_API_KEY -e ZEND_BOT_PRIVATE_KEY -e GEMINI_API_KEY -e OWNER=yourhandle pulsebot
FROM node:20-slim
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY dist ./dist
COPY examples/bots ./examples/bots
ENV NODE_ENV=production
USER node
CMD ["node", "examples/bots/gemini-pulse.mjs"]
