FROM nginx:alpine

ENV PORT=8000 \
    DATA_DIR=/app/storage

RUN addgroup -g 10001 -S app && adduser -u 10001 -S -G app app

WORKDIR /app

COPY --chown=10001:10001 index.html about.html model.html ./
COPY --chown=10001:10001 assets ./assets
COPY --chown=10001:10001 data ./static_data
COPY nginx.conf.template /etc/nginx/nginx.conf.template

RUN mkdir -p /app/storage && chown -R 10001:10001 /app

USER 10001

EXPOSE 8000

CMD ["sh", "-c", "sed \"s/__PORT__/${PORT:-8000}/g\" /etc/nginx/nginx.conf.template > /tmp/nginx.conf && exec nginx -e stderr -c /tmp/nginx.conf -g 'daemon off;'"]
