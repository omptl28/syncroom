# SyncRoom production image: one Node process serves the React app, the REST API and the
# WebSocket sync endpoint on a single port.
#
#   docker build -t syncroom .
#   docker run -p 8080:8080 syncroom      # then open http://localhost:8080
#
# Two stages: "build" has dev tools (TypeScript, Vite) and compiles everything; the final
# image only gets the compiled output + production dependencies, so it is small and has
# no compilers in it.

# ---------- stage 1: build ----------
FROM node:24-bookworm-slim AS build
WORKDIR /app

# Copy only manifests first: Docker caches the (slow) npm ci layer until a manifest changes.
COPY package.json package-lock.json tsconfig.base.json ./
COPY server/package.json server/
COPY client/package.json client/
COPY bench/package.json bench/
COPY e2e/package.json e2e/
RUN npm ci --include-workspace-root --workspace server --workspace client

COPY server server
COPY client client
RUN npm run build -w client && npm run build -w server

# ---------- stage 2: run ----------
FROM node:24-bookworm-slim
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080
WORKDIR /app

COPY package.json package-lock.json ./
COPY server/package.json server/
COPY client/package.json client/
COPY bench/package.json bench/
COPY e2e/package.json e2e/
RUN npm ci --omit=dev --workspace server && npm cache clean --force

COPY --from=build /app/server/dist server/dist
COPY --from=build /app/client/dist client/dist

# Never run as root inside the container.
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/dist/index.js"]
