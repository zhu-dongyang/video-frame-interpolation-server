FROM node:20-bookworm-slim

# 安装 Python、pip 与 FFmpeg
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 \
      python3-pip \
      ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Python 依赖（Debian bookworm 需要 --break-system-packages）
COPY python/requirements.txt ./python/requirements.txt
RUN pip3 install --no-cache-dir --break-system-packages -r ./python/requirements.txt

# Node 依赖
COPY package.json ./
RUN npm install --omit=dev

COPY . .

ENV PORT=3001 \
    PYTHON_BIN=python3 \
    FFMPEG_BIN=ffmpeg \
    MAX_FILE_SIZE_MB=100 \
    MAX_DURATION_SEC=60 \
    MAX_LONG_EDGE=1920 \
    MAX_SHORT_EDGE=1080 \
    FILE_TTL_MINUTES=30

EXPOSE 3001

CMD ["node", "server/index.js"]
