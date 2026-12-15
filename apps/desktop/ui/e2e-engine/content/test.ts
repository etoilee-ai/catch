import { expect } from "@playwright/test";
import { devServer } from "../server";

export const contentPort = process.env.CATCH_ENGINE_CONTENT_PORT ?? "4183";
export const { setFaults, startOver, control, controlAgent, stepAgent, homeDir, test } =
  devServer(contentPort);
export { expect };
