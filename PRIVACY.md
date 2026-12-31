# Bunny A — Privacy Policy

*Updated 2026-12-30. Covers the Mac and Windows workstations, Bunny Host, phone browser and Android and iOS companions.*

## Summary

Bunny A runs on your own computer. **The developer does not collect, receive, sell or share any of your data.**
There are no analytics, advertising, tracking or crash-reporting services in the apps.

## What stays on your computer

- Your tasks, approvals and their receipts, schedules, notifications, memory notes, paired-device records and settings
  are stored in Bunny A's data folder on your computer. Old finished tasks and notifications are pruned automatically.
- The Mac app saves chats and drafts locally, including project and attachment references, verification commands, acceptance criteria and the Local only setting. Delete individual chats from the history.
- Speech is transcribed on your computer by a local Whisper model. Raw audio is not saved.
- Local AI models (through Ollama) run on your computer; prompts sent to them do not leave it. Ollama itself can keep
  recent conversations on your computer to answer faster (`~/Library/Caches/ollama` on a Mac). Programs in Bunny A's Mac
  sandbox cannot read them.
- Diagnostics are written locally and redacted. Bunny does not upload diagnostics automatically.
- Bunny A keeps a list of errors and crashes on your computer so that they can be repaired. It leaves out keys, your
  requests and the contents of files. An error message of an AI provider is cleaned, but part of its text, even a
  whole sentence, can remain when the provider quotes what it was given.
  The list is never sent by Bunny A. A coding agent that you ask to repair the errors reads it.

## When data leaves your computer — only if you turn it on

- **Hosted models.** An API key or a signed-in provider account can authorize requests. The provider receives the prompt and any included context under its own privacy policy. Local only blocks cloud models and web research.
- **Mac web research.** Preparing the search uses local processing. Selecting **Search the web** authorizes Claude to search using the selected questions and write a summary using the original question and checked quotes. Searches can reach web services and Bunny reads source pages to check quotes. The requests use your Claude plan. Attachments are excluded. Text you paste into a question is part of that question.
- **Diagnostics.** If you ask a hosted coding assistant to investigate errors or provide an exported report, it can receive the report contents. Review them first.
- **Remote access from your phone.** If you enable remote access, your phone talks to your computer over HTTPS through the
  tunnel or proxy you choose (Bunny A can start a Cloudflare tunnel for you). That provider carries the encrypted
  traffic between your phone and your computer under its own privacy policy.
- **Connected services.** Connectors you authorise (such as folders or accounts) are used only for actions you request
  and, where an action has consequences, approve.

## The Android companion

- Asks for one permission: Internet access.
- Connects only to the HTTPS address you type in — your own computer — and refuses plain HTTP.
- Stores that address and a pairing credential protected by the Android Keystore. Chat text is kept in memory only
  and is gone when the app closes.
- Revoking the phone on your computer, choosing "Forget Locally" in the app, or uninstalling the app removes its access.

## iPhone, iPad and phone browser

The native iOS app stores the pairing token and Host identifier in the device Keychain. The phone browser uses a separate session. Revoke paired devices from the workstation when access is no longer needed.

## Answers on a paired phone

Your computer sends a paired phone the text of a chat answer only for a chat started on that same phone and written by a model stored on your computer. Common folder paths and recognizable keys are removed first. Of requests made elsewhere it sees that they exist, their state and their model, not what was asked. It does see the names of Missions with their steps and agents, goals, schedules and monitors. It sees the SkyDives it started itself, not those of the computer or of other phones, and not their reports in the SkyDive folder of SkyDrive. It does not see the Goals folder, where Bunny keeps the work on a `/goal` and the chat it came from. The rest of SkyDrive is shared with every paired phone. It sees that Live Skydive runs, not what is on your screen. The mobile apps keep these answers in memory only.

## Your choices

- Revoke paired devices before uninstalling. Removing local app data does not erase files you exported or data already sent to other providers.
- Because the developer holds none of your data, there is nothing for the developer to export or delete on request.

## Children

Bunny A is not directed at children under 13.

## Changes and contact

Changes to this policy are published in this file with a new effective date.
Questions: open an issue at https://github.com/COMRADEART/bunny-A/issues.
