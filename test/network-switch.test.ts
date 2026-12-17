import { afterEach, expect, it, vi } from "vitest";
import { AutonomiClient, parseManifestLink } from "@withautonomi/ant-browser-sdk";
import { AntHost } from "../src/offscreen/host.js";

vi.mock("@withautonomi/ant-browser-sdk", () => ({
  AutonomiClient: { connect: vi.fn() }, parseManifestLink: vi.fn(),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("does not start a stored lookup after an entry open lost its original network", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("chrome", { runtime: { getURL: (path: string) => path } });
  const address = "a".repeat(64);
  let finish!: () => void;
  vi.mocked(parseManifestLink).mockReturnValue(new Promise(resolve => {
    finish = () => resolve({ kind: "file", address });
  }));
  const host = new AntHost();
  host.configure({ bootstrapMultiaddr: "custom-a", stayConnected: false });
  const source = { link: "ant://" + address, entry: "movie.mp4" };
  const pending = host.recover(() => host.open(source, { detectType: true }));
  expect(parseManifestLink).toHaveBeenCalledOnce();
  host.configure({ bootstrapMultiaddr: "custom-b", stayConnected: false });
  await expect(pending).rejects.toThrow("Network settings changed");
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(AutonomiClient.connect).not.toHaveBeenCalled();
});
