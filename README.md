# Commitment Ledger by Spectrum Nova

**Receipts for every promise.** Who promised what, by when, with the exact quote as proof.

The quote shows what your notes say. It cannot prove the notes themselves are true or complete.

Commitment Ledger is a tool and agent skill that records who agreed to do what, when it is due and which exact source quote supports the deadline or delivery. It carries the list into the next meeting without dropping earlier changes or open questions.

## Try it in 2 minutes

In a fresh chat, paste the [chat-only prompt](skills/commitment-ledger/references/chat-prompt.txt) and then this block of fictional notes. See [chat routes and test results](#chat).

```text
Meeting date: November 20, 2026
Perspective: Dana's organization is our side. Acme is the only client and the agreed recipient of the rollout plan.

November 16, 2026 | Acme kickoff
Dana: I'll send the rollout plan Friday.

Undated | On the call
Alex at Acme: I'll ask IT about a test account.

November 19, 2026 | Email from Alex at Acme
Alex at Acme: Monday works for us instead.

November 20, 2026 | Team chat
Dana: The draft is ready.
```

Expect a readable result headed "Draft, not checked".

- **Dana, send the rollout plan.** Open. Due Monday, November 23, 2026, moved from Friday, November 20.
- **Alex at Acme, ask IT about a test account.** Open. No date given.
- **Follow-up.** Did Dana send the final rollout plan to Acme, and on what date?

## Before you paste real notes

Pasting notes into a chat app shares them with its provider. Use an account approved for that data.

Saved files, including sources, notes and Desk imports, keep the full note text. Treat them as confidential as the originals. Desk is the [Executive Operating Desk demo](https://desk.spectrumnovaholdings.com).

## Preparing your notes

Give each note a date and a speaker label. Mark a missing date as undated. If all you have is an AI meeting summary, ask your AI to rewrite it as dated lines in `Name: sentence` format using only the dates, speakers and statements in the summary. Tell it to leave any missing date or speaker unknown.

## For agents and developers

### Install the skill

Copy the whole `skills/commitment-ledger` folder from this checkout into a Codex CLI or Claude Code project. Run the client from that project's root.

#### Codex CLI

With Codex already installed, set `LEDGER_CHECKOUT` to the absolute path of this checkout. From the root of the project where you want the skill, copy the folder.

```sh
mkdir -p .agents/skills
cp -R "$LEDGER_CHECKOUT/skills/commitment-ledger" .agents/skills/
codex
```

Open the `/skills` chooser and select `commitment-ledger`, or type `$commitment-ledger`. Give it the paths to your notes and prior list. To save the result, name a new output path. [Codex skill setup](https://developers.openai.com/codex/skills)

#### Claude Code

With Claude Code already installed, set `LEDGER_CHECKOUT` to the absolute path of this checkout. From the root of the target project, copy the folder and start Claude Code.

```sh
mkdir -p .claude/skills
cp -R "$LEDGER_CHECKOUT/skills/commitment-ledger" .claude/skills/
claude
```

Use `/commitment-ledger` with the paths to your notes and prior list. [Claude Code skill setup](https://code.claude.com/docs/en/skills)

### Check a saved list locally

Use Node 22 or newer to run the checker on the proposed v1 file before carrying it forward. Exit 0 means valid. Exit 1 identifies a data or evidence problem. Exit 2 means the checker could not read the file, use the command or run on the installed Node version.

```sh
node skills/commitment-ledger/scripts/check-list.mjs examples/acme-rollout.v1.json
```

Use the path to your proposed file in place of the sample path. An installed skill uses the checker inside its own folder. The checker reads the list and reports issues without modifying it.

When you give the skill text or Markdown note files, it creates a separate sources JSON file and checks the result against your original notes. To run the same check yourself, pass both the sources file and the original note paths.

```sh
node skills/commitment-ledger/scripts/check-list.mjs list.json --sources sources.json --notes meeting.txt update.md
```

Include any original notes needed to verify history you carry forward. The [format reference](skills/commitment-ledger/references/list-format.md#validate-a-list) explains what the checker compares.

#### Speaker labels for the checker

When you pass `--notes`, the original note must name the speaker of any completion, cancellation or deadline-change proof. Use one of these forms.

- A `Speaker: Dana` header above the note.
- A name and colon on the proof line, as in `Dana: I sent the rollout plan to Acme.`
- A named email header, as in `From: Dana <dana@example.test>`.

If the quote has no clear speaker, ask who said it and when. Keep the row Open pending completion or cancellation proof and leave an established deadline in place.

### Optional Desk import

From the checkout, run the importer to print the proposed Ledger on stdout and questions on stderr.

```sh
node skills/commitment-ledger/scripts/check-list.mjs --import-desk path/to/desk.json
```

Add `--existing path/to/ledger.json` when replaying an import into a prior Ledger. The importer keeps the original Desk export and reopens an unproved closure with a question. Save the proposal to a new file and check it before carrying it forward. See [v1 format and import](skills/commitment-ledger/references/list-format.md).

### Versions and contributions

The checker reads Ledger v1 and imports Desk v1. See the [format reference](skills/commitment-ledger/references/list-format.md) for version compatibility. Use fictional data in bug reports and proposed changes. Run `node --test test/check-list.test.mjs` before opening a pull request.

## Chat

Start a fresh chat and paste the [chat-only prompt](skills/commitment-ledger/references/chat-prompt.txt), your dated and labeled notes, whose side counts as ours, and the prior list if you have one. The answer starts with "Draft, not checked". For JSON, ask for it explicitly and supply the [v1 sample](examples/acme-rollout.v1.json).

Tested December 6, 2026 with the current chat-only prompt and the 13 packets in test/chat-packets. Gemini passed all 13. Claude passed the 6 it ran (K1 and F to J) and had passed the original packets earlier that day. ChatGPT passed 12; it marked one same-weekday deadline Unresolved instead of Open, and after a one-sentence fix it passed that packet twice. The free Copilot at copilot.com passed 12; in one of two runs of packet K1 it left out an undated promise. Microsoft 365 Copilot was not tested. Whichever app you use, check each due date and status against its quotes before relying on the list.

- **Claude (tested in chat).** Start a chat in the browser at claude.ai, then paste the prompt and notes. [Claude setup](https://support.claude.com/en/articles/8114491-get-started-with-claude)
- **ChatGPT (tested in chat).** At chatgpt.com, select New chat and paste the prompt and notes into the message box. [ChatGPT setup](https://help.openai.com/en/articles/12677804-what-is-chatgpt-faq)
- **Google Gemini (tested in chat).** In the Gemini web app, select New chat and enter the prompt and notes. [Gemini setup](https://support.google.com/gemini/answer/13275745?hl=en)
- **Microsoft Copilot (free consumer, tested in chat).** The maintainer used copilot.microsoft.com. Use the free browser chat with a personal Microsoft account. [Free Copilot setup](https://support.microsoft.com/en-gb/microsoft-365-copilot/what-s-the-difference-between-microsoft-copilot-free-and-copilot-in-microsoft-365)
- **Microsoft 365 Copilot (work accounts).** Untested. In browser Copilot, sign in with a work or school account and choose Chat. [Work Copilot setup](https://support.microsoft.com/en-us/microsoft-365-copilot/get-started-with-microsoft-365-copilot-chat)

## Fictional Acme rollout

The [sample JSON](examples/acme-rollout.v1.json) should pass the checker and give this result.

- **Dana.** Send the rollout plan. Open, due Monday, November 23, 2026. Dana's November 16 quote “I'll send the rollout plan Friday.” establishes the original date. Alex's November 19 quote “Monday works for us instead.” changes it. “The draft is ready.” on November 20 does not confirm receipt.
- **Alex at Acme.** Ask IT about a test account. Open, with no date given. The call note says “I'll ask IT about a test account.”

If a named source later says “Dana sent the rollout plan to the client Monday morning.” in a dated note, the list can mark Dana Completed when the agreement identifies Acme as the client. The [design examples](docs/DESIGN.md#examples-with-expected-answers) also cover conflicting dates, replay, internal hand-offs and conditional promises.

## Data handling

Use only the notes and files you are authorized to share. The checker and importer run locally without an account or network access. A chat or CLI model receives the notes you give it for processing. Follow your account's data policy and avoid connected sources when working with a supplied list. Keep the original notes and imported exports in approved storage.

## Support

Commitment Ledger is free and provided as is under the Apache 2.0 license, without warranty. To report a problem or ask a question, open a GitHub issue in this repository. Use fictional or redacted notes in issues, never real confidential notes. Issues are reviewed weekly and answered when possible. For other questions, email info@spectrumnovaholdings.com. Changes between versions are listed in [CHANGELOG.md](CHANGELOG.md).

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for copyright information.
