import { expect } from "@playwright/test";
import { devServer } from "../server";

export const designPort = process.env.CATCH_ENGINE_DESIGN_PORT ?? "4182";
export { designNow, type Faults } from "../server";
export const { setFaults, startOver, control, controlAgent, stepAgent, homeDir, call, test } =
  devServer(designPort);
export { expect };
