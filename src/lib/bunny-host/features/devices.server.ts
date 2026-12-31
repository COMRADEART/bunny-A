import { randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { MISSION_ACTIVE } from "../../bunny-missions/machine.ts";
import {
  CodedRefusal, DEVICE_SESSION_MS, deviceExpiresAt, DevicePresence, DeviceStreams, hostId as stableHostId, lockedOut, OperationLedger, WindowLimiter,
  WorkstationRequiredError,
} from "../device-authority.server.ts";
import { CommandRefusedError, HostUnavailableError, registerDiagnosticSecret } from "../failure.server.ts";
import { body, deviceName, equal, FailureLimiter, hash, json, text } from "../http-io.server.ts";
import { passingFault } from "../persistence.server.ts";
import { workReader } from "../work-lifecycle.server.ts";
import type { Commands, Host } from "./host.server.ts";

/** Paired phones: pairing, their limits, their sign-out and what ends with it. */
export function devicesFeature(host: Host) {
  // M-A-3 T9R-F02 (D3/D5): admission-time liveness of the device behind a one-time answer or a staged change. A
  // revoked, signed-out or expired device's earlier answers never authorize anything again.
  host.missions.deviceActive = (actor) => {
    if (!actor.startsWith("device:")) return true;
    const row = host.db.db.prepare("SELECT d.created_at AS createdAt, d.revoked_at AS revokedAt, p.last_seen_at AS lastSeenAt FROM devices d LEFT JOIN device_presence p ON p.device_id=d.id WHERE d.id=?").get(actor.slice("device:".length)) as { createdAt: number; revokedAt: number | null; lastSeenAt: number | null } | undefined;
    return !!row && row.revokedAt === null && !lockedOut(host.db.db).has(actor.slice("device:".length)) && row.createdAt + DEVICE_SESSION_MS > Date.now() && deviceExpiresAt(row.createdAt, row.lastSeenAt ?? null) > Date.now();
  };
  // M-A-3 T9: one stable installation identity (persisted) plus this boot's epoch; a phone pins the first and
  // refuses to act on a view from another Host or an earlier epoch.
  const hostIdentity = { hostId: stableHostId(host.db.db), epoch: host.manager.instanceId, startedAt: Date.now() };
  const presence = new DevicePresence(host.db.db);
  const ledger = new OperationLedger();
  const deviceStreams = new DeviceStreams();
  const deviceCommands = new WindowLimiter(60, 60_000);
  const deviceReads = new WindowLimiter(300, 60_000);
  const deviceStreamOpens = new WindowLimiter(30, 60_000);
  const readWork = workReader(host.db.db);
  let pairing: { codeHash: string; expiresAt: number } | null = null;
  // Per-client limit stops guessing from one source; the global cap stops header rotation.
  // Pairing codes carry 96 bits of entropy, so both limits are defence in depth.
  const clientAttempts = new FailureLimiter(5, 600000);
  const globalAttempts = new FailureLimiter(100, 600000, 1);
  /**
   * Ends the authority a device granted. M-A-3 T9R-F02: runs for workstation revocation AND self sign-out. Everything
   * that can admit new work is invalidated synchronously, in the same turn as the revocation commit, so no answer,
   * batch, consent or staged change of this device is admitted afterwards; Mission and Agent stops follow.
   */
  const endDeviceGrants = async (deviceActor: string, cause: "signout" | "revocation") => {
    const answers = host.missions.endDeviceAnswers(deviceActor, cause);
    const staged = host.missions.invalidateDeviceStaging(deviceActor, cause);
    let batches = 0,
      delegations = 0;
    for (const row of host.db.db
      .prepare("SELECT id, mission_id AS missionId FROM approval_batches WHERE status='active' AND created_by=?")
      .all(deviceActor) as { id: string; missionId: string }[])
      try {
        host.missions.revokeBatch(row.missionId, row.id, `workstation (revoked ${deviceActor})`);
        batches++;
      } catch {
        /* Already ended by its own lifecycle. */
      }
    const agentsToStop: string[] = [];
    for (const row of host.db.db.prepare("SELECT id, agent_id AS agentId FROM agentic_authorizations").all() as { id: string; agentId: string }[])
      try {
        const e = host.missions.agentic.get(row.id);
        if (!e || e.authorization_provenance?.actor !== deviceActor || !["ACTIVE", "PAUSED", "WAITING_FOR_USER"].includes(e.current_state)) continue;
        host.missions.syncAgentic(host.missions.agentic.state(e.id, "REVOKED"));
        delegations++;
        agentsToStop.push(row.agentId);
      } catch {
        /* A corrupt or already-ended record fails closed; Stop remains available on the workstation. */
      }
    // Envelopes this device granted are revoked before anything is awaited (no admission can use them after this line).
    const revokedMissions: string[] = [];
    for (const mission of host.missions.store.missionsIn([...MISSION_ACTIVE, "failed"]))
      try {
        if (!mission.authorizationId) continue;
        const envelope = host.missions.store.authorization(mission.authorizationId);
        if (!envelope || envelope.revokedAt || envelope.grantedBy !== deviceActor) continue;
        host.missions.store.saveAuthorization({ ...envelope, revokedAt: Date.now() });
        revokedMissions.push(mission.id);
      } catch {
        /* Unreadable: the Mission is listed for Stop below and fails closed at admission. */
      }
    const stopReason = `workstation (${cause === "signout" ? "signed out" : "revoked"} ${deviceActor})`;
    for (const agentId of agentsToStop)
      try {
        const profile = host.agents.store.agent(agentId);
        if (profile && !profile.stoppedAt && !profile.completedAt) await host.agents.stop(agentId, stopReason);
      } catch {
        /* Stop remains available on the workstation. */
      }
    // M-A-3 T9R: a Mission whose envelope this device approved stops (a failed one stays failed and its revoked envelope
    // refuses any Retry). Already-admitted effects finish and are recorded as they happened.
    const approvals = revokedMissions.length;
    let unstopped = 0;
    for (const missionId of revokedMissions)
      try {
        // Re-read: an earlier awaited stop may have let a concurrent Retry re-arm this Mission.
        if (MISSION_ACTIVE.includes(host.missions.store.mission(missionId).state)) await host.missions.stop(missionId, stopReason);
      } catch {
        // The revoked envelope still refuses every further admission; Stop remains available on the workstation.
        unstopped++;
      }
    // M-A-3 T9R-F01: a LOST device (workstation revocation) also stops workstation-approved Missions it started, resumed or
    // answered. A self sign-out leaves them to the owner's independent authority; its unused answers already ended above.
    if (cause === "revocation") await host.missions.endDeviceDriven(deviceActor);
    return { answers, staged, batches, delegations, approvals, unstopped };
  };
  /** A phone that shows the code of the owner's screen gets a sign-in of its own. */
  const pair = async (call: { req: IncomingMessage; res: ServerResponse }) => {
    if(!host.containment.allows("http")) return json(call.res,{error:new HostUnavailableError().message},503);
    const key=String(call.req.headers["x-bunny-pair-client"] ?? "bridge").slice(0,80);const now=Date.now();
    if(clientAttempts.blocked(key,now)) return json(call.res,{error:"Pairing attempts limited. Try again later."},429);
    const reject=(status:number,error:string)=>{clientAttempts.fail(key,now);globalAttempts.fail("*",now);return json(call.res,{error},status);};
    try {
      const input=await body(call.req);
      // The request body may finish after the code expires. Check at redemption.
      const redeemedAt = Date.now();
      if(!pairing || pairing.expiresAt <= redeemedAt || !equal(hash(text(input.code,100)),pairing.codeHash)) {
        // Only a wrong code meets the limit for everyone: strangers who guess do not lock out the owner's phone.
        if(globalAttempts.blocked("*",now)) return json(call.res,{error:"Pairing attempts limited. Try again later."},429);
        return reject(403,"Invalid or expired pairing code.");
      }
      const deviceToken=randomBytes(32).toString("base64url");const id=randomUUID();
      registerDiagnosticSecret(deviceToken);
      host.db.db.prepare("INSERT INTO devices VALUES(?,?,?,?,NULL)").run(id,deviceName(input.name),hash(deviceToken),redeemedAt);
      pairing=null;clientAttempts.succeed(key);host.manager.emit(host.db.event("device.paired",null,`Paired device ${id}`));
      return json(call.res, { token: deviceToken, deviceId: id, hostId: hostIdentity.hostId });
    } catch {
      return reject(400, "Pairing request failed.");
    }
  };

  const commands: Commands = {
    "pairing.create": (call) => {
      if (!call.local) throw new Error("Pairing can only be initiated on the workstation.");
      call.pairCode = randomBytes(12).toString("base64url");
      pairing = { codeHash: hash(call.pairCode), expiresAt: Date.now() + 600000 };
      // Earlier failures were guesses at a code that no longer exists; they must not lock the fresh code out.
      clientAttempts.entries.clear();
      globalAttempts.entries.clear();
      host.manager.emit(
        host.db.event(
          "pairing.created",
          null,
          "One-time pairing code created; expires in 10 minutes.",
        ),
      );
    },
    "device.revoke": async (call) => {
      // The workstation revokes any device; a paired device may only sign itself out.
      const id = call.data.id === undefined && call.device ? call.device.id : text(call.data.id, 200);
      if (call.device && id !== call.device.id)
        throw new WorkstationRequiredError("Revoking another device requires workstation access on the Windows Host.");
      if (!host.db.db.prepare("SELECT 1 FROM devices WHERE id=? AND revoked_at IS NULL").get(id)) throw new CommandRefusedError("Unknown or already revoked device.");
      // Out first, saved second: a lost phone must not stay in because the disk is full.
      lockedOut(host.db.db).add(id);
      const closed = deviceStreams.closeDevice(id);
      const write = () => { host.db.db.prepare("UPDATE devices SET revoked_at=? WHERE id=? AND revoked_at IS NULL").run(Date.now(), id); };
      const finish = async () => {
      // M-A-3 T9R-F02 (D5): sign-out and revocation both end the device's FUTURE authority at once: unused one-time
      // answers, staged changes awaiting promotion, batches it created, Agentic consent and Mission envelopes it
      // granted. History, completed work and independent workstation approvals are kept. Only a workstation
      // revocation of a lost device also stops workstation-approved Missions the device drove (F01).
      const cause = call.local ? "revocation" : "signout";
      const ended = await endDeviceGrants(`device:${id}`, cause);
      host.manager.emit(
        host.db.event(
          "device.revoked",
          null,
          `Device credential revoked: ${id} by ${call.local ? "the workstation" : "the device itself (sign out)"}; ${closed} open stream(s) closed; ${ended.answers} unused one-time answer(s), ${ended.staged} staged change(s), ${ended.batches} batch(es), ${ended.delegations} Agentic consent(s) and ${ended.approvals} Mission approval(s) it granted ended${ended.unstopped ? `; ${ended.unstopped} Mission(s) could not be stopped and need Stop on the workstation` : ""}.`,
        ),
      );
      };
      try { write(); await finish(); } catch (error) {
        if (!passingFault(error)) throw error;
        host.containment.background({ subsystem: "persistence" }, async () => {
          for (;;) {
            await host.containment.saveable();
            try { write(); await finish(); return; } catch (again) { if (!passingFault(again)) throw again; }
            await new Promise<void>((done) => setTimeout(done, 1_000).unref());
          }
        });
        throw new CodedRefusal("NOT_SAVED_YET", "This phone is locked out now, but that could not be saved yet. Bunny saves it as soon as it can. If Bunny restarts before that, revoke the phone again.", 503);
      }
    },
  };
  return { hostIdentity, presence, readWork, ledger, deviceCommands, deviceStreamOpens, deviceReads, deviceStreams, pair, commands };
}
