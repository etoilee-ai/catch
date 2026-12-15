// Keep bundle identity and the Rust build's channel together, including debug packages in CI.
export function buildChannel(command, args, env) {
  const fallback = command === "dev" || args.includes("--debug") || args.includes("-d") ? "dev" : "stable";
  const channel = env.CATCH_RELEASE_CHANNEL ?? fallback;
  if (!["dev", "nightly", "stable"].includes(channel)) {
    throw new Error(`Unknown CATCH_RELEASE_CHANNEL: ${channel}`);
  }
  if (command === "dev" && channel !== "dev") {
    throw new Error("The development server requires CATCH_RELEASE_CHANNEL=dev");
  }
  const suffix = channel === "stable" ? "" : `.${channel}`;
  const label = channel === "stable" ? "" : ` ${channel[0].toUpperCase()}${channel.slice(1)}`;
  return { channel, config: { identifier: `ai.etoilee.catch${suffix}`, productName: `Catch${label}` } };
}
