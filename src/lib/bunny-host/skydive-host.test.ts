import test from "node:test";
import assert from "node:assert/strict";
import { Words, hostWithModels, type Body } from "./host-with-models.fixture.ts";

test("a dive's steps have room to finish, and one that ran out of room ends with a whole sentence", async () => {
  const room: number[] = [];
  const host = await hostWithModels((asked, body) => {
    if (!asked.startsWith("You are Bunny SkyDive")) return {};
    room.push(body.options.num_predict);
    return asked.includes("0 ft (Touchdown") ? new Words("Insulate first. Then ask an instal", "length") : new Words("Fine.");
  });
  try {
    const { dive } = (await host.ok("skydive.start", { topic: "Heat pump or gas boiler", saveToSkyDrive: false })).data as { dive: Body };
    const done = await host.until("the dive ends", async () => {
      const now = ((await host.ok("skydive.get", { id: dive.id })).data as { dive: Body }).dive;
      return now.status !== "running" && now;
    });
    assert.equal(done.status, "completed", done.error);
    assert.equal(done.touchdown.output, "Insulate first.");
    assert.ok(room.length === 6 && room.every((tokens) => tokens >= 900), `room per step: ${room}`);
  } finally {
    await host.close();
  }
});
