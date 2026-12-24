# Loft server. Needs Node >= 22.13 for node:sqlite; one npm dependency (unpdf, for reading PDFs).
FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server.js pdf.js push.js live.js schedule.js stats.js calls.js ./
COPY public ./public
COPY mcp ./mcp
ENV NODE_ENV=production \
    PORT=4321 \
    LOFT_DATA_DIR=/data \
    LOFT_TRUST_PROXY=1 \
    LOFT_REQUIRE_INVITE=1
# Mount persistent storage at /data (Railway/Render volume, or docker run -v loft-data:/data).
RUN mkdir -p /data
EXPOSE 4321
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://localhost:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
