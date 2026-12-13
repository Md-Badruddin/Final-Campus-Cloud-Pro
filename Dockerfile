# Build stage
FROM node:20-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

# Serve stage
FROM nginx:alpine
# Vite outputs to /app/dist; Create React App outputs to /app/build
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80