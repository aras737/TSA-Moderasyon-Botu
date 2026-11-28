# TMF Moderasyon Botu — Agent Instructions

These instructions are the project-wide engineering contract for every coding agent working in this repository. Follow them before changing code.

## 1. Project context

- Runtime: Node.js 20.x.
- Language/module system: JavaScript, CommonJS (`require` / `module.exports`).
- Discord integration: discord.js v14.
- Deployment target: Render.
- Bot branding shown to users: **TMF**. Preserve existing command names, Turkish wording, embeds, custom emoji conventions, and interaction behavior unless the task explicitly requests a product change.
- Prefer the repository's existing architecture and utilities over introducing new frameworks or dependencies.

## 2. Non-negotiable protected files

**Never read-modify-write, edit, format, rename, move, delete, or regenerate these files:**

- `events/korumasistemleri.js`
- `services/sunucuYedek.js`

They contain protected Anti-Raid / server-backup behavior. Do not include them in automated formatters, refactors, codemods, or bulk edits. If a requested task appears to require changing either file, stop and explain the conflict; do not make the change.

## 3. Engineering loop (ECC-inspired)

For every non-trivial task, use this sequence:

1. **Understand:** inspect the relevant command, event, service, utilities, tests, and callers. Trace the full interaction/data flow before editing.
2. **Plan:** state the smallest safe change, affected files, invariants, and regression risks. Split unrelated work into separate commits.
3. **Test first:** add or update a focused regression test for the reported bug or new behavior where the project test structure permits it. Reproduce the failure before changing implementation when practical.
4. **Implement:** make the smallest maintainable patch. Preserve existing behavior outside the requested scope.
5. **Review:** inspect the complete diff, search for related call sites, check authorization and error paths, and verify protected files remain untouched.
6. **Verify:** run the project checks and relevant tests. Report exact commands and actual results; never claim a test passed if it was not run.
7. **Record:** summarize changed files, commit SHA, known limitations, and any required post-deploy action.

Do not claim completion based only on code generation or a successful commit.

## 4. Discord interaction and persistent-panel rules

- Do not use time-limited `createMessageComponentCollector` or `awaitMessageComponent` for panels that must survive process restarts.
- Route persistent buttons, select menus, and modal submissions through the established command `interactionHandler` / interaction registry architecture in `index.js`.
- Persist state required after restart using the existing `services/storage.js` API. Do not rely only on in-memory Maps, Sets, collectors, closures, or process-local variables for durable panel state.
- Use stable, namespaced custom IDs. Validate their structure and resolve referenced state from trusted storage; never trust arbitrary IDs or values supplied by a component interaction.
- A panel must continue to render and update its embeds after restart. When updating a panel, preserve its intended embed layout, fields, footer, timestamp, attachments, and components unless the action explicitly changes them.
- Enforce the original panel's authorization rules on every interaction. Check guild, user, role, ownership, and permission requirements server-side; hiding a button is not authorization.
- Acknowledge every interaction within Discord's deadline. Handle expired, missing, duplicate, or already-processed state safely and return a clear Turkish response.
- Make destructive actions idempotent where possible; prevent double-clicks and duplicate ticket/action creation.
- If old messages cannot be migrated because they lack persisted state, explain that they must be recreated after deployment. Never promise old panels will work without verifying their state.

## 5. Security and reliability

- Never hardcode, print, commit, or expose bot tokens, API keys, passwords, private keys, or secret environment values. Use environment variables and safe placeholders in examples.
- Treat message content, interaction options, custom IDs, Roblox API responses, webhook payloads, files, and external service responses as untrusted input. Validate type, length, format, ownership, and authorization.
- Use least-privilege Discord permissions. Check role hierarchy and bot permissions before moderation actions.
- For global or bulk moderation, require the established approval flow and preserve audit/reporting behavior. Never bypass confirmation or authorization to make a test pass.
- Avoid logging tokens, full secrets, sensitive user data, or unnecessary message contents. Logs should identify the failing operation without leaking credentials.
- Do not swallow errors silently. Add useful context to logs and provide safe user-facing errors.
- Bound retries, loops, payload sizes, and external API calls. Handle rate limits, missing members/channels, partial data, timeouts, and network failures.
- Do not add a dependency unless the need is demonstrated and its maintenance/security impact is reviewed.

## 6. Existing project conventions

- Use CommonJS and the existing discord.js v14 patterns.
- Keep user-facing bot text in Turkish unless the existing feature is intentionally multilingual.
- Use `utils/emojis.js` and `emoji('alias')` for existing custom emoji aliases. Do not replace established TMF custom emojis with arbitrary Unicode symbols.
- Reuse `services/storage.js`, `utils/db.js`, `utils/interaction-registry.js`, and existing helpers rather than creating parallel storage or dispatch systems.
- Preserve slash-command schemas and existing command names unless the task explicitly changes them.
- Keep embeds within Discord limits (field count, field/value lengths, aggregate embed size) and set safe `allowedMentions` for generated reports where appropriate.
- Keep secrets out of embeds, error replies, test fixtures, screenshots, and commit messages.

## 7. Change management

- Work on a feature/fix branch and open or update a pull request; do not push directly to `main` for ordinary fixes.
- Keep commits focused and describe the behavior changed.
- Do not merge a PR, trigger a production deploy, alter Render environment variables, or perform destructive production actions unless the user explicitly asks.
- Before merging, inspect the full diff and CI result. Confirm the two protected files above are unchanged.
- After an explicitly requested deploy, verify the Render deploy reaches `live` and inspect startup logs before reporting success.
- Never force-push, reset user work, delete data, or rewrite history without explicit approval.

## 8. Required verification

For a normal code change, run:

```bash
npm ci
npm run check
npm audit --omit=dev --audit-level=moderate
```

Also run focused tests for the changed behavior. If a command cannot be run locally, use the repository's GitHub Actions result when available and clearly identify it as CI verification rather than a local run.

Before reporting completion:

- Inspect `git diff --check` and the full diff.
- Confirm no unrelated files changed.
- Confirm `events/korumasistemleri.js` and `services/sunucuYedek.js` are unchanged.
- Report test commands, outcomes, changed files, commit/PR links, and any required panel recreation or deployment step.

## 9. Scope discipline

Do not combine unrelated refactors with a bug fix. Do not rewrite stable systems just to match a preferred style. Prefer incremental changes with regression tests, explicit rollback paths, and observable outcomes. If requirements are ambiguous or a safe implementation would change user-visible behavior, ask one focused question before proceeding.
