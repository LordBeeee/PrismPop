FROM python:3.12.10-slim-bookworm
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg ca-certificates libfontconfig1 libgl1 libegl1 libgl1-mesa-dri \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app/apps/renderer
COPY apps/renderer/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY apps/renderer/ ./
COPY maps/ /app/maps/
COPY assets/ /app/assets/
RUN mkdir -p /data
ENTRYPOINT ["python", "-m", "renderer.cli"]
CMD ["list-maps"]
