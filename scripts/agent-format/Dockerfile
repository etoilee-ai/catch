FROM node:24.22.3-bookworm-slim
# Required CI supplies reviewed pins; nightly/manual runs resolve official tags at build time only.
ARG CLAUDE_VERSION=latest
ARG CODEX_VERSION=latest
ARG ACP_ASSETS
COPY --chmod=555 acp-install.ts /opt/catch-format/
RUN ACP_ASSETS="$ACP_ASSETS" node /opt/catch-format/acp-install.ts
COPY --chmod=555 versions.ts contract.json /opt/catch-format/
RUN node /opt/catch-format/versions.ts validate "$CLAUDE_VERSION" "$CODEX_VERSION" \
    && npm install --fetch-retries=1 --fetch-timeout=60000 --global --no-audit --no-fund "@anthropic-ai/claude-code@$CLAUDE_VERSION" "@openai/codex@$CODEX_VERSION"
COPY --chmod=555 fake-model.ts record.ts desktop.ts acp-record.ts acp-client.ts /opt/catch-format/
USER node
WORKDIR /tmp
ENTRYPOINT ["node", "/opt/catch-format/record.ts"]
