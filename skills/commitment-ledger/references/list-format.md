# Commitment Ledger v1

A Ledger is a UTF-8 JSON object with `format` set to `commitment-ledger`, `version` set to `1`, and a `commitments` array. An empty array is valid. See the [fictional Acme example](../../../examples/acme-rollout.v1.json).

## Commitments

- `id` is a unique, stable string. Keep it when the owner, deadline or status changes.
- `owner` names the person or agent responsible. Use `Unassigned` when the source does not establish an owner. `title` states the agreed action.
- `party` is `our_side`, `client`, `vendor`, `other`, or null when unknown. `madeBy` records who made the promise. Its `kind` is `person`, `agent` or `unknown`, with an optional `name`. Record these details only when the source establishes them.
- `due` is a real calendar date in YYYY-MM-DD or null. `dueEvidenceId` links to the history entry that supports it. Use null for both fields when there is no active date. Retain an established date unless qualifying evidence changes it or shows that the active date is unclear. Relative dates need a source date. If a bare weekday is the source note's own weekday, use null for both fields and keep the row Open. Keep the quote and ask which week was meant. If dates conflict, keep both quotes, leave the active date blank, set the row to `Unresolved` and ask which date applies.
- `status` is `Open`, `Completed`, `Unresolved` or `Cancelled`. Keep agreements without enough delivery proof Open. Save earlier evidence in `history` and ask for missing facts in the optional `questions` array.
- `intendedRecipient` has `kind` of `recipient`, `none` or `unknown`. A known recipient has a `name`, a `party` or null, and a `basis`. Use `source` with an `evidenceId` that names that recipient, or `caller` for the caller's explicit agreement details. A source quote must show that the named destination was agreed. Use `none` only for actions that need no recipient.
- `history` contains entries in recorded order. Each entry has an `id`, `sourceId`, `label`, `sourceDate`, `speaker`, `quote` and `effect`. Use a calendar date or null for `sourceDate`. When known, record the person or agent who spoke in `speaker`. Preserve exact quotes and earlier effects. Replay the same source ID and quote without adding a second entry to the row.
- `conditions` is an array of objects. Each has exact condition `text`, an `evidenceId` for the quote that contains it, and a `metEvidenceId` for the quote showing that it was met. Use null until there is proof. Record an early delivery quote in history and keep the row Open until each condition is proved. Keep explicit prerequisites such as `pending finance approval` even when the checker cannot prove them. The checker ties a qualifier to an explicit promise or to a statement that names the same item. It can also read a qualifier in the clause immediately after a promise. An unrelated statement in the same note does not add a condition.
- `completion` is null or contains `confirmedBy`, `evidenceId`, `proofType` and `recipient`. The linked quote must be dated and attributed to the confirmer. `proofType` is `delivery` or `owner_confirmation`. Record the agreed recipient's resolved name, or null for a qualifying action that needs no recipient.

- `cancellationEvidenceId` is required when `status` is `Cancelled`. It links to the dated cancellation sentence in `history`. Keep `completion` null and preserve the original promise and earlier history. Omit this field on new rows that are not cancelled.

## Validate a list

With Node 22 or newer, run:

```sh
node skills/commitment-ledger/scripts/check-list.mjs list.json
node skills/commitment-ledger/scripts/check-list.mjs list.json --sources notes.json
node skills/commitment-ledger/scripts/check-list.mjs list.json --sources notes.json --notes meeting.txt update.md
```

A valid list exits 0. Invalid data or evidence exits 1. An unreadable input or invalid command exits 2. Warnings and errors go to standard error and identify the row, field and reason. Validating a list does not create an output file.

The optional sources file contains a `sources` array. Each entry has a unique `id` matching a history `sourceId`, and `text` containing the exact quote. If the source file includes `date` or `speaker`, they must agree with the history entry. The checker compares the supplied text. It cannot verify the authenticity or completeness of a note.

Use `--notes` with one or more original UTF-8 text or Markdown files. Each history quote must occur verbatim in a single note file. When you also pass `--sources`, every source entry's full `text` must occur verbatim in a single note file, and the usual source ID, date and speaker checks still apply. Include notes for history carried over from the prior list. A missing quote or source text exits 1. An unreadable note file exits 2. The checker leaves all three kinds of input files untouched. Use Source ID and Date headers when available to cross-check the history metadata. With original notes present, a completion, cancellation or deadline change needs a matching `Speaker:` header, a name and colon on the proof line, or an email `From:` header with a display name. The proof line takes precedence over the note header. A sources manifest cannot replace a speaker label in the original note. If no clear speaker is labeled, ask who said it and when. Keep a pending completion or cancellation Open and retain the established deadline. Validation with only `--sources` still uses the manifest and Ledger history.

Link the exact proof sentence. Delivery proof must be dated on or after the promise date. The speaker can be the owner, a named person on the agreed recipient's side, or a confirmer already supported by qualifying evidence for this promise. With `--notes` or `--sources`, the checker also compares the sentence with the supplied text. Qualifiers such as "final" can still name the same item. A generic phrase such as `the client` needs one declared client destination.

The same delivery clause must link the verb to the promised item and the agreed recipient. For example, `sent` must describe what was sent and who it went to. For sharing or uploading, the sentence must show that the recipient can get the item, for example from their portal. With `has` or `got`, the recipient must have or get the item itself. "Acme has the rollout plan" or "Acme got the rollout plan from Dana" can qualify. "Acme has questions about the rollout plan" and "Acme got comments on the rollout plan" leave it Open. "Dana got the rollout plan over to Acme" states delivery of the item to Acme. A negation, future plan, hedge, question, internal hand-off or reference to another item or recipient defeats the proof. Wording such as "emailed Acme about the rollout plan" only establishes contact. A draft or review copy leaves a final-item promise Open. If the promise was to send a draft, a sentence proving delivery of that draft to the agreed recipient can complete it. Ignore unrelated sentences in the note. If another sentence disputes the delivery, including "Actually it bounced.", keep both quotes and mark the row Unresolved. Do the same if an eligible speaker later denies delivery. A proof failure otherwise leaves the row Open with a question. The checker needs `--notes` or `--sources` to accept proof that rests on `has` or `got`. An action with no recipient still needs the owner's confirmation.

In every checker mode, use a quote from the owner or a named person on the recipient's side to establish or change a deadline. The original promise can also establish its deadline when the speaker is the named promise maker recorded in `madeBy.name`. If you pass `--notes`, the original note must identify the promise maker as the speaker. The quote must identify the item and say when it is due. The Desk import rules below cover dates saved without supporting evidence. A short reply such as "Monday works for us instead" can identify the item only when exactly one promise has a date it could replace and no other date in that message or thread could move, such as a scheduled call. If another date could move or there is no single prior deadline, keep the existing deadline and ask which item the reply changes. Include the surrounding message or thread text so the checker can see other scheduled dates. For separate notes from the same thread, use a shared `Thread:` header. Keep competing quotes and mark conflicting dates Unresolved. A prerequisite still needs dated evidence that names the covered item or action and demonstrates that it was met before delivery.

Cancellation proof is a dated sentence that identifies the item and clearly drops it without a hedge or question. For an action with no recipient, use the owner's quote. For a promise with a recipient, use a named person on the agreed recipient's side. Examples include `cancel`, `cancelled`, `drop`, `no longer need`, `called off` and `never mind`. Keep a recipient-bound promise Open and ask the recipient if the owner alone cancels. The agent judges what the sentence means, and the checker tests the evidence and links.

## Import a Desk export

```sh
node skills/commitment-ledger/scripts/check-list.mjs --import-desk desk.json
node skills/commitment-ledger/scripts/check-list.mjs --import-desk desk.json --existing list.json
```

The importer accepts a Desk v1 export with `format` equal to `executive-operating-desk`. The original Desk size and row limits apply. The proposed Ledger JSON goes to standard output, and questions and diagnostics go to standard error. The importer only reads its input files. Save a proposed output separately only after deciding where it belongs.

`deskSources` stores each accepted export's SHA-256 in `sha256` and original JSON text in `text`. An imported row carries the hash in `deskSourceHash` and its zero-based position in `deskRowIndex`. The hash and position determine the row ID. Repeating an import produces the same IDs and history. With `--existing`, a previously imported hash returns the existing Ledger unchanged. For a different export with the same title or a shared labeled promise quote, the importer asks which row matches. A match needs clarification before those rows are combined.

A saved Desk completion without a dated, recipient-specific quote becomes Open with a question asking for proof. The original Completed status stays in the original export. When an imported deadline lacks a supporting quote, it remains visible with a null `dueEvidenceId`. The checker warns only if that date matches the preserved original row. A new or changed deadline needs its own quote. If the historical notes disagree, the import also asks which date was agreed.

## Preserve extra fields

Version 1 readers keep unrecognized fields and their values, including nested objects, arrays and numbers that exceed JavaScript's safe precision. Use the module's `parseLedgerJson` and `stringifyLedgerJson` when reading and writing a proposal in code. A raw numeric token may be represented internally by a JSON raw value so the writer can retain its precision. Duplicate keys are invalid. Extra fields do not act as proof and do not bypass checks on known fields.
