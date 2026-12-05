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
    adduser -D -u 10001 fmkal

USER fmkal
WORKDIR /home/fmkal

COPY --from=builder /out/fmkal-agent /usr/local/bin/fmkal-agent

ENV FMKAL_AGENT_CONFIG=/home/fmkal/.fmkal-agent/config.json

ENTRYPOINT ["/usr/local/bin/fmkal-agent"]
CMD ["start"]
