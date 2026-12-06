# Lint and test image for the Home Assistant integration (STYLE-9, TEST-4). Monorepo-only.
# Python 3.12 is the oldest hacs.json's minimum Home Assistant allows, so the tests run on the oldest
# interpreter users can have. scripts/dev/home-assistant-check.mjs builds and runs it, so no host
# Python packages are needed.
FROM python:3.12.16-slim
COPY requirements-dev.txt /tmp/requirements-dev.txt
RUN pip install --no-cache-dir --disable-pip-version-check -r /tmp/requirements-dev.txt
ENV PYTHONDONTWRITEBYTECODE=1 RUFF_CACHE_DIR=/tmp/ruff-cache
WORKDIR /src
