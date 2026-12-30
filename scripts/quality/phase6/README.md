# Phase 6 pilot records

Run from the checkout root with Python 3.10 or newer. Keep records in a private folder outside version control. Use one folder per candidate and cohort. Initialize only a new study. This creates header-only files and refuses to replace existing logs.

~~~sh
python3 -B -m unittest discover -s scripts/quality/phase6 -v
python3 -B scripts/quality/phase6/pilot.py "$STUDY" --init
python3 -B scripts/quality/phase6/pilot.py "$STUDY" --manifest "$FREEZE/candidate.sha256"
~~~

Use the SHA-256 of the complete source manifest as the candidate field, after verifying the actual source matches it. Separately check the installer checksum. This aggregate tool cannot establish consent, interpret free text or inspect the installed build.

- **sessions.csv** — One line per consenting first-time user, P01 through P10. Use YYYY-MM-DD local dates and yes or no flags. Keep unsuccessful trials. Record whole seconds, rounding elapsed time up. A verified result requires a correct saved file opened by the participant and independently checked by the moderator. Leave unknown durations blank. Do not count a retry as a fresh start.
- **followup.csv** — One interview on day 15 or later per session. List distinct voluntary use dates in days 8 through 14, separated by spaces. Enter a brief task description only if the participant would keep doing it. Leave the task blank otherwise. Review the text manually. Record checks, tool switches and workarounds in plain language. A missing interview stays missing.
- **issues.csv** — One row per observed incident. Use privacy, data_loss, approval, false_status or duplicate for critical incidents. Other categories are workflow, accessibility, performance, setup and other. Record the affected area and a short, de-identified observation, including impact and retry outcome. No names, prompts, raw logs, identifiers from the application, credentials or private paths. Use a CSV editor that treats all fields as plain text.

A critical incident immediately triggers HOLD. Incomplete data gives PENDING. For a full cohort, at least nine correct files opened within five minutes on fresh, ready profiles without coaching and seven users returning independently on three or more days in week two with a named task give TARGETS_MET. Otherwise the result is BELOW_TARGET. Exit codes are 0 for targets met, 1 for hold or below target, 2 for pending or invocation errors, and 3 for invalid records or file errors. Require a valid JSON report as well as the exit code. No result promotes a release.

Preserve aggregate history and separate any subsequent build. If feedback is withdrawn, remove that person's linked observations and recompute the report. Never use the synthetic test fixtures as field evidence.
