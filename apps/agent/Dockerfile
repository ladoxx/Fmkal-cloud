# syntax=docker/dockerfile:1

FROM golang:1.22-alpine AS builder
WORKDIR /src

COPY go.mod ./
COPY cmd ./cmd
COPY internal ./internal

RUN go test ./... && \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/fmkal-agent ./cmd/fmkal-agent

FROM alpine:3.20
RUN apk add --no-cache ca-certificates tzdata && \
    addgroup -g 1001 fmkal && \
    adduser -D -u 1001 -G fmkal fmkal && \
    mkdir -p /home/fmkal/.fmkal-agent /config /data && \
    chown -R 1001:1001 /home/fmkal /config /data

USER 1001:1001
WORKDIR /home/fmkal

COPY --from=builder /out/fmkal-agent /usr/local/bin/fmkal-agent

ENV FMKAL_AGENT_CONFIG=/config/config.json

ENTRYPOINT ["/usr/local/bin/fmkal-agent"]
CMD ["start"]
