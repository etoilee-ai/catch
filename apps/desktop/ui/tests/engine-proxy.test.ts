import { expect, it } from "vitest";
import { forwardedOrigin } from "../engine-proxy";

it("translates only a loopback preview's own origin", () => {
  const target = "http://127.0.0.1:4180";
  for (const host of ["localhost:4174", "127.0.0.1:5173", "localhost:4175"]) {
    expect(forwardedOrigin(target, host, `http://${host}`)).toBe(target);
    expect(forwardedOrigin(target, host, "https://attacker.example")).toBe("https://attacker.example");
    expect(forwardedOrigin(target, host, "null")).toBe("null");
    expect(forwardedOrigin(target, host)).toBeUndefined();
  }
  for (const host of ["attacker.example:4174", "localhost.evil:4174", "localhost:4174@evil"]) {
    expect(forwardedOrigin(target, host, `http://${host}`)).toBe(`http://${host}`);
  }
});
