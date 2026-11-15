# Neon move, Stage 0, S0.20 (#6354): the test container. Same pinned base image
# as apps/api/Dockerfile. Node built-ins only: nothing is installed. The probe is
# copied here from scripts/migration/ by copy-probe.mjs before each build.
FROM node:26.5.1-alpine@sha256:233761595746769ebfdb6090f44fc7cdf818ae0ce62d2b37e0367723b9823e36
WORKDIR /app
COPY neon-tcp-probe.mjs server.mjs ./
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
