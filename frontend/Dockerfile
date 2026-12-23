# Multi-stage Dockerfile supporting Vite dev server and Nginx production build.

FROM node:26-bookworm-slim AS base

WORKDIR /app
COPY package*.json ./
RUN npm ci

# -------------------------------------------------------------------
# Development target (used by docker-compose.yml)
# -------------------------------------------------------------------
FROM base AS dev
COPY . .
EXPOSE 5173
CMD ["npm", "run", "dev", "--", "--host", "0.0.0.0"]

# -------------------------------------------------------------------
# Production build stage
# -------------------------------------------------------------------
FROM base AS build
ARG VITE_API_BASE_URL=/api
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL}
COPY . .
RUN npm run build

# -------------------------------------------------------------------
# Production static server + reverse proxy stage
# -------------------------------------------------------------------
FROM nginx:1.27-alpine AS prod
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
