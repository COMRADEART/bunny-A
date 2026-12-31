import { actorOf, CodedRefusal, type Principal, WorkstationRequiredError } from "../device-authority.server.ts";
import { type DeviceDrive, driveForDevice } from "../device-skydrive.ts";
import { SkyDriveError, skyDriveRootFor, SkyDriveVault } from "../skydrive.server.ts";
import type { Commands, Host } from "./host.server.ts";

/** SkyDrive: the files Bunny keeps, for the owner and for a phone. */
export function skydriveFeature(host: Host) {
  // Bunny SkyDrive: local-first private cloud vault hosted on this workstation (synced across paired devices via HTTPS).
  const skyDrive = new SkyDriveVault(skyDriveRootFor({ data: host.dataDirectory, installed: host.paths.installed, explicit: !!(host.options.dataDirectory ?? process.env.BUNNY_HOST_DATA_DIRECTORY) }));
  /** The drive as one principal may use it: a device does not get the reports of SkyDives it did not start. */
  const driveFor = (principal: Principal): DeviceDrive => {
    if (principal.kind === "workstation") return skyDrive;
    return driveForDevice(skyDrive, host.skyDive.reportsOf(actorOf(principal)));
  };
  const runSkyDrive = <T>(fn: () => T): T => {
    try {
      return fn();
    } catch (err) {
      if (err instanceof SkyDriveError) throw new CodedRefusal(err.code, err.message, err.status);
      throw err;
    }
  };

  const commands: Commands = {
    "skydrive.stats": (call) => {
      const s = runSkyDrive(() => call.drive.summary());
      call.extra = { data: call.local ? s : { ...s, root: "[Bunny SkyDrive Vault]" } };
    },
    "skydrive.list": (call) => {
      call.extra = { data: runSkyDrive(() => call.drive.list(call.data.path ?? "")) };
    },
    "skydrive.mkdir": (call) => {
      const entry = runSkyDrive(() => call.drive.mkdir(call.data.path));
      host.manager.emit(host.db.event("skydrive.mkdir", null, `Created SkyDrive folder /${entry.path}.`));
      call.extra = { data: { entry } };
    },
    "skydrive.read": (call) => {
      const encoding = call.data.encoding === "base64" ? "base64" : call.data.encoding === "utf8" ? "utf8" : undefined;
      call.extra = { data: runSkyDrive(() => call.drive.read(call.data.path, { encoding })) };
    },
    "skydrive.write": (call) => {
      const result = runSkyDrive(() =>
        call.drive.write(call.data.path, {
          // Passed through as it came: the vault refuses anything but text, instead of saving an empty file over a real one.
          content: call.data.content as string,
          encoding: call.data.encoding === "base64" ? "base64" : "utf8",
          expectedSha256: typeof call.data.expectedSha256 === "string" ? call.data.expectedSha256 : null,
          actor: call.actor,
        }),
      );
      host.manager.emit(host.db.event("skydrive.write", null, `Saved SkyDrive file /${result.entry.path} (${result.entry.size} B).`));
      call.extra = { data: result };
    },
    "skydrive.move": (call) => {
      const entry = runSkyDrive(() => call.drive.move(call.data.from, call.data.to));
      host.manager.emit(host.db.event("skydrive.move", null, `Moved SkyDrive item to /${entry.path}.`));
      call.extra = { data: { entry } };
    },
    "skydrive.delete": (call) => {
      const item = runSkyDrive(() => call.drive.remove(call.data.path, { actor: call.actor }));
      host.manager.emit(host.db.event("skydrive.delete", null, `Moved /${item.originalPath} to SkyDrive Trash.`));
      call.extra = { data: { trashItem: item } };
    },
    "skydrive.search": (call) => {
      const hits = runSkyDrive(() =>
        call.drive.search(call.data.query ?? "", {
          maxResults: typeof call.data.maxResults === "number" ? call.data.maxResults : 40,
          includeContent: call.data.includeContent !== false,
        }),
      );
      call.extra = { data: { hits } };
    },
    "skydrive.versions": (call) => {
      call.extra = { data: { versions: runSkyDrive(() => call.drive.versions(call.data.path)) } };
    },
    "skydrive.restoreVersion": (call) => {
      const entry = runSkyDrive(() => call.drive.restoreVersion(call.data.path, String(call.data.versionId ?? ""), { actor: call.actor }));
      host.manager.emit(host.db.event("skydrive.restore_version", null, `Restored prior version of /${entry.path}.`));
      call.extra = { data: { entry } };
    },
    "skydrive.trash.list": (call) => {
      call.extra = { data: { items: runSkyDrive(() => call.drive.listTrash()) } };
    },
    "skydrive.trash.restore": (call) => {
      const entry = runSkyDrive(() => call.drive.restoreTrash(String(call.data.trashId ?? ""), call.data.overridePath));
      host.manager.emit(host.db.event("skydrive.trash_restore", null, `Restored /${entry.path} from SkyDrive Trash.`));
      call.extra = { data: { entry } };
    },
    "skydrive.trash.purge": (call) => {
      if (!call.local) throw new WorkstationRequiredError("Permanent SkyDrive Trash purge is workstation-only.");
      const res = runSkyDrive(() => skyDrive.purgeTrash(typeof call.data.trashId === "string" && call.data.trashId ? call.data.trashId : null));
      host.manager.emit(host.db.event("skydrive.trash_purge", null, `Permanently purged ${res.purged} SkyDrive Trash item(s).`));
      call.extra = { data: res };
    },
    "skydrive.manifest": (call) => {
      call.extra = { data: runSkyDrive(() => call.drive.manifest()) };
    },
    "skydrive.share.create": (call) => {
      const ttl = typeof call.data.ttlMinutes === "number" ? call.data.ttlMinutes : 60;
      const share = runSkyDrive(() => call.drive.createShare(call.data.path, { ttlMinutes: ttl, actor: call.actor }));
      host.manager.emit(host.db.event("skydrive.share_created", null, `Created temporary SkyDrive share link for /${share.path}.`));
      call.extra = { data: { share } };
    },
    "skydrive.share.list": (call) => {
      call.extra = { data: { shares: runSkyDrive(() => call.drive.listShares()) } };
    },
    "skydrive.share.revoke": (call) => {
      const res = runSkyDrive(() => call.drive.revokeShare(String(call.data.shareId ?? call.data.token ?? "")));
      host.manager.emit(host.db.event("skydrive.share_revoked", null, `Revoked a SkyDrive share link.`));
      call.extra = { data: res };
    },
  };
  return { skyDrive, runSkyDrive, driveFor, commands };
}
