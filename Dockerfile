# Cloud image for MCPize (or any container host).
# The server works inside /workspace, a folder inside the container.
# NOTE: the container disk is temporary. Anything not pushed to Git is lost on restart.
FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends git python3 python3-pip python-is-python3 ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server.js ./

# Run as a normal user, never as root.
RUN useradd -m -u 10001 bridge \
 && mkdir -p /workspace \
 && chown -R bridge:bridge /workspace /app
USER bridge

ENV CLOUD_MODE=1 \
    PORT=8080 \
    PROJECT_DIR=/workspace \
    NODE_ENV=production

EXPOSE 8080
CMD ["node", "server.js"]
