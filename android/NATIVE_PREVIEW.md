# Native Android companion

Since MA5-S1 the launcher opens `NativeCompanionActivity`, a native Views client. The legacy WebView `MainActivity`
and its notification bridge were removed; the manifest keeps only the old component name, `.MainActivity`, as an
`activity-alias` of the native activity so home-screen icons pinned by earlier versions still resolve after an upgrade.
The compiled app references no `android.webkit` class (checked on `classes.dex` by `scripts/build-android.ps1`).

See [Using the companion](README.md#using-the-companion) for the current tabs. Paired devices can manage files inside the dedicated vault. Workstation approvals, shell commands and permanent trash deletion stay on the computer.

Session protection is unchanged: the device credential is encrypted with an Android Keystore AES-GCM key, the paired
Host identity is pinned on every response, HTTP and redirects are refused, and every command carries the pinned Host id
and the epoch of the view it came from. Failures are classified: revoked or expired access and a changed Host identity
stop polling and ask to pair again; network and Host outages retry with bounded backoff (2 s doubling to 60 s, a Host
`Retry-After` is honoured). The pairing screen is `FLAG_SECURE`.

The companion uses live event invalidation with HTTPS polling while visible. Polling backs off when the workstation is unavailable. The screen ignores stale responses and keeps draft text across tab changes. The manifest requests only INTERNET.

Physical Android checks used a separate QA package and a temporary USB HTTPS relay. The development build passed pairing, recovery, navigation and self-revocation on a Samsung running Android 17. Private-network delivery, TalkBack and a release-signed upgrade still need verification.

The build accepts Java 21.0.x at or above the patch in `native-preview-toolchain.json` (`java.minimumPatch`); CI pins
`java.ciPinned`. Tool hashes are verified as before. Public beta remains NO-GO.
