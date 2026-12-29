# Mac interaction check

**Status — NOT RUN with an observer.** Automated renderings and programmatic focus tests do not establish the spoken output or real keyboard traversal.

Use a disposable Mac profile, a test Host with temporary credentials, the Cedar fixture from the [moderator guide](observation.md) and a local model. Record the build, macOS version, input settings and window size. Check the classic layout first. Turn on **View → Preview project layout**. Run the workflow once using only the keyboard with Keyboard Navigation enabled, then again with VoiceOver and its standard navigation. Record the actual spoken names, focus order and any unreachable control. Keep private information out of notes.

| Check | Expected behavior | Observed |
|---|---|---|
| Search and return | Collapse the sidebar with ⌘\ then use ⌘K. Focus is visible in search. Open Files by typing SkyDrive and pressing Return. ⌘L returns to Message. Tab and Shift-Tab can leave the controls. | NOT RUN |
| First draft | From an empty chat, navigate to the example. The draft stays editable and unsent. Confirm the selected project, model and Local only status are understandable. | NOT RUN |
| Approval | Prepare a project write. The pending count and scope are clear. ⌘5 opens Approvals with the sidebar collapsed. Decline the first proposal and verify no file. Approve a fresh proposal. | NOT RUN |
| Stop | With two disposable jobs, check Work, Stop and Approvals in every section. ⌥⌘. offers distinct job names. Escape stops neither. Choose one and verify only that job stops. | NOT RUN |
| Result | Open Projects → Results. Identify a long filename, open the verified update, read it and close it. Confirm focus returns to a useful control. | NOT RUN |
| Appearance | Repeat at 820 × 592 and a larger size, in light, dark, increased contrast, larger text and reduced motion. Check focus indicators, text clipping and the reading area during work. Check the character and notch. | NOT RUN |
| Return | Switch back to classic. Check existing shortcuts, theme, drafts and project selection. | NOT RUN |

Mark each row with separate keyboard and VoiceOver observations, including the failed step for any blocker. Retest failures on the changed build. Any loss of access to Stop or approvals blocks rollout.
