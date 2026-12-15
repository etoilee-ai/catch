import { openStreamingConversation } from "../e2e-engine/design/sample.ts";
import { continueHere, send } from "../e2e-engine/support/chat.ts";
import type { Shot } from "./screen-capture.ts";

export const server = "design";
export const shots: Shot[] = [
  {
    file: "extra-compact-permission.png",
    light: true,
    setup: (page) => page.setViewportSize({ width: 720, height: 480 }),
    act: async (page) => {
      await openStreamingConversation(page);
      await continueHere(page);
      await send(page, "run the tests");
      await page.getByRole("region", { name: "需要你的授权" }).waitFor();
    },
  },
];
