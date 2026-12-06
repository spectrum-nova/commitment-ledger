import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const deskStatuses = ["Open", "Completed", "Unresolved"];
const statuses = [...deskStatuses, "Cancelled"];
const parties = ["our_side", "client", "vendor", "other"];
const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const months = ["January", "February", "March", "April", "May", "June", "July",
  "August", "September", "October", "November", "December"];
const dateWords = new RegExp(
  "\\b(\\d{4}-\\d{2}-\\d{2})\\b|\\b(" + months.map(month =>
    month.slice(0, 3) + "(?:" + month.slice(3) + ")?").join("|") + ")\\s+(\\d{1,2}),?\\s+(\\d{4})\\b",
  "gi",
);
const relativeWords = new RegExp(
  "\\b(?:(next|this coming|this) )?(today|tomorrow|" + days.join("|") + ")\\b", "gi",
);
const notProof = /\b(?:not|never|maybe|might|but|if|unless|unsent|pending|wrong|different|another|drafts?)\b/i;
const deliveryActions = "send|deliver|submit|email|provide|share|forward|give|hand|transmit|distribute|present|issue|mail";
const needRecipient = new RegExp("^(" + deliveryActions + "|ask|tell|contact|notify)\\s", "i");
const documentedActions = new Map([
  ["send", "sent"], ["deliver", "delivered"], ["submit", "submitted"],
  ["email", "emailed"], ["provide", "provided"], ["share", "shared"],
  ["forward", "forwarded"], ["give", "gave"], ["hand", "handed"],
  ["transmit", "transmitted"], ["distribute", "distributed"], ["present", "presented"],
  ["issue", "issued"], ["mail", "mailed"], ["ask", "asked"], ["tell", "told"],
  ["contact", "contacted"], ["notify", "notified"], ["update", "updated"],
  ["finish", "finished"], ["complete", "completed"], ["review", "reviewed"],
  ["sign", "signed"], ["approve", "approved"], ["publish", "published"],
  ["schedule", "scheduled"], ["prepare", "prepared"], ["save", "saved"],
  ["post", "posted"], ["record", "recorded"], ["create", "created"],
  ["check", "checked"], ["test", "tested"], ["fix", "fixed"],
  ["run", "ran"], ["write", "wrote"], ["countersign", "countersigned"],
  ["attend", "attended"], ["collect", "collected"], ["file", "filed"],
]);

class InputError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

const isRecord = value => value !== null && typeof value === "object"
  && !Array.isArray(value) && !JSON.isRawJSON(value);
const hasText = (value, max = Infinity) =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max;
const optionalText = value => value === null || value === undefined || hasText(value);
const norm = value => value.trim().replace(/\s+/g, " ").toLowerCase();
const stripStop = value => value.trim().replace(/[.!]$/, "");
const digest = value => createHash("sha256").update(value, "utf8").digest("hex");
const hashPattern = /^[a-f0-9]{64}$/;
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const whole = value => new RegExp("(?<![\\p{L}\\p{N}])" + escapeRegex(value)
  + "(?![\\p{L}\\p{N}])", "iu");

export function parseLedgerJson(text) {
  let value;
  try {
    value = JSON.parse(text, (_key, item, context) => {
      if (typeof item === "number" && String(item) !== context.source) {
        return JSON.rawJSON(context.source);
      }
      return item;
    });
  } catch {
    throw new InputError("Expected valid JSON.");
  }

  // Scan keys after the native parser has checked the complete JSON grammar.
  const containers = [];
  for (const match of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\]]/gs)) {
    const token = match[0];
    if (token === "{") containers.push(new Set());
    else if (token === "[") containers.push(null);
    else if (token === "}" || token === "]") containers.pop();
    else if (containers.at(-1) && /^\s*:/.test(text.slice(match.index + token.length))) {
      const key = JSON.parse(token);
      if (containers.at(-1).has(key)) throw new InputError("JSON object has a duplicate key.");
      containers.at(-1).add(key);
    }
  }
  return value;
}

export function stringifyLedgerJson(value) {
  return JSON.stringify(value, null, 2) + "\n";
}

function equivalentInteger(value, expected) {
  if (value === expected) return true;
  if (!JSON.isRawJSON(value) || Number(value.rawJSON) !== expected) return false;
  const [, negative, wholePart, fraction = "", exponent = "0"] =
    /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(value.rawJSON);
  const significant = (wholePart + fraction).replace(/^0+/, "");
  if (!significant) return expected === 0;
  const digits = significant.replace(/0+$/, "");
  const power = Number(exponent) - fraction.length + significant.length - digits.length;
  return !negative && Number.isSafeInteger(power) && power >= 0 && power <= 15
    && digits + "0".repeat(power) === String(expected);
}

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function calendarWords(text) {
  return [...text.matchAll(dateWords)].map(match => {
    if (match[1]) return match[1];
    const month = months.findIndex(name =>
      name.slice(0, 3).toLowerCase() === match[2].slice(0, 3).toLowerCase()) + 1;
    return [match[4], String(month).padStart(2, "0"), match[3].padStart(2, "0")].join("-");
  });
}

function datedWords(text, anchor) {
  if (/\b(?:or|between|either|not|except)\b/i.test(text)) return [];
  const explicit = calendarWords(text);
  if (explicit.length) return explicit.every(validDate) ? [...new Set(explicit)] : [];
  if (!validDate(anchor)) return [];
  const matches = [...text.matchAll(relativeWords)];
  if (matches.some(([, qualifier]) => /^(?:next|this coming)$/i.test(qualifier ?? ""))) return [];
  return [...new Set(matches.map(([, , word]) => {
    const date = new Date(anchor + "T00:00:00Z");
    const target = days.findIndex(day => day.toLowerCase() === norm(word));
    const offset = word.toLowerCase() === "today" ? 0 :
      word.toLowerCase() === "tomorrow" ? 1 : (target - date.getUTCDay() + 7) % 7;
    date.setUTCDate(date.getUTCDate() + offset);
    return date.toISOString().slice(0, 10);
  }))].filter(Boolean);
}

function dateClaim(entry, title) {
  const quote = entry.quote;
  if (/\?|\b(?:could|might|maybe|tentative|proposed)\b/i.test(quote)) return [];
  const statement = norm(stripStop(quote));
  const acknowledgement = /^(.+?) works for (?:us|me|the team)(?: instead)?$/.exec(statement);
  if (acknowledgement) return duePhrase(acknowledgement[1], entry.sourceDate);

  const action = norm(stripStop(title));
  const item = action.replace(/^\S+\s+/, "").split(" to ")[0];
  if (item === action) return [];
  const itemPattern = escapeRegex(item.replace(/^the /, ""));
  const schedule = new RegExp("^(?:the )?" + itemPattern
    + "(?: deadline)? (?:is due|will be due|is scheduled for|deadline is|is now due|"
    + "is|moved|changed|rescheduled) (.+)$").exec(statement);
  if (schedule) {
    const shift = /^from .+ to (.+)$/.exec(schedule[1]);
    return duePhrase(shift?.[1] ?? schedule[1], entry.sourceDate);
  }
  const agreement = promisedAction(quote);
  if (!agreement) return [];
  const actionText = agreement[2].split(/\s+(?:if|unless|provided that|subject to)\b/i)[0];
  if (!actionText.startsWith(action + " ")) return [];
  const tail = actionText.slice(action.length + 1);
  const statementTail = tail.startsWith("to ") ? destinationAndTime(tail.slice(3)).time : tail;
  return duePhrase(statementTail.replace(/ instead$/, ""), entry.sourceDate);
}

function duePhrase(value, anchor) {
  const phrase = value.replace(/^(?:on|by|to) /, "");
  if (timeSuffix(phrase) || new RegExp("^this (?:" + days.join("|") + ")$", "i").test(phrase)) {
    return datedWords(phrase, anchor);
  }
  return [];
}

function noteDeadlineOrder(history, row) {
  const target = row.intendedRecipient;
  const origin = target?.basis === "source" && history.find(entry =>
    entry.id === target.evidenceId && entry.sourceDate === null && promisedAction(entry.quote)
    && dateClaim(entry, row.title).some(date => calendarWords(entry.quote).includes(date)));
  return [...history].sort((left, right) => {
    const byOrigin = Number(right === origin) - Number(left === origin);
    const byDate = (left.sourceDate ?? "9999-99-99").localeCompare(right.sourceDate ?? "9999-99-99");
    return byOrigin || byDate || Number(!!promisedAction(right.quote)) - Number(!!promisedAction(left.quote));
  });
}

function dueClaims(history, row, evidence) {
  const established = new Set();
  const ordered = evidence?.notes.length ? noteDeadlineOrder(history, row) : history;
  return ordered.map(entry => {
    const original = dateClaim(entry, row.title);
    const sourced = original.length ? [] : sourcedDueChange(entry, row, evidence);
    const dates = original.length ? original : sourced;
    const revision = original.length === 1
      && /\b(?:instead|moved|changed|rescheduled|replaced|new deadline)\b/i.test(entry.quote);
    const changesDate = revision || sourced.length
      || (established.size > 0 && dates.some(date => established.size !== 1 || !established.has(date)));
    const unattributed = !!evidence?.notes.length && (!original.length || changesDate)
      && !originalNoteAttributes(entry, evidence);
    if (!unattributed) {
      if (revision || sourced.length === 1) established.clear();
      for (const date of dates) established.add(date);
    }
    return { entry, day: entry.sourceDate ?? "", dates, revision, sourced, unattributed };
  });
}

function currentDueDates(claims) {
  claims = claims.filter(claim => !claim.unattributed);
  const sourcedRevision = claims.some(claim => claim.sourced.length === 1);
  if (sourcedRevision) claims.sort((a, b) => a.day.localeCompare(b.day));

  const dates = new Set();
  let revisionDay;
  for (const claim of claims) {
    if (claim.revision || claim.sourced.length === 1) {
      if (!sourcedRevision || claim.day !== revisionDay) dates.clear();
      revisionDay = claim.day;
    }
    for (const date of claim.dates) dates.add(date);
  }
  return dates;
}

const promiseWording =
  /^(.+?)(?:['’]ll| will| shall| (?:has )?agreed to| agrees to| (?:has )?promised to| promises to| committed to) (.+)$/;
const conditionMarker =
  /\b(?:only\s+(?:when|if)|provided(?:\s+that)?|(?:contingent|conditional|conditioned|depends)\s+on|subject\s+to|requires|pending|unless|assuming|as\s+long\s+as|on\s+condition\s+that|if|once|after|until)\b/gi;
const sentenceBreak = /([!?;]+|(?<!\b(?:inc|ltd|corp|co|llc|mr|ms|dr))\.(?=\s|$))/gi;

function beforeCondition(text) {
  const marker = [...text.matchAll(conditionMarker)].find(match => match.index > 0);
  return (marker ? text.slice(0, marker.index) : text).trim();
}

function matchesPromise(clause, entry, row) {
  const promise = promiseWording.exec(norm(clause));
  if (!promise) return false;
  const [, actor, action] = promise;
  const { verb, item } = expectedAction(row);
  const expected = verb + " " + item;
  if (!action.startsWith(expected) || !/^(?:$|[ ,:])/.test(action.slice(expected.length))) return false;
  return actor === norm(row.owner)
    || (actor === "i" && (!hasText(entry.speaker) || norm(entry.speaker) === norm(row.owner)));
}

function conditionSubject(prefix, row, previousWasPromise) {
  const subject = norm(prefix).replace(/:$/, "")
    .replace(/ (?:is(?: still)?|was|remains|will be|shall be)$/, "");
  if (previousWasPromise
      && /^(?:it|this|(?:this|the) (?:delivery|commitment|promise)|condition|prerequisite|requirement)$/.test(subject)) {
    return true;
  }
  const { item } = expectedAction(row);
  if (!item) return false;
  const namedItem = "(?:the )?" + escapeRegex(item.replace(/^the /, ""));
  const action = "delivery|submission|sending|completion|release";
  return new RegExp("^(?:" + namedItem + "(?:(?:['’]s)? (?:"
    + action + "))?|(?:the )?(?:" + action + ") of " + namedItem + "|sending " + namedItem + ")$")
    .test(subject);
}

function leadingCondition(clause, marker, entry, row, previousWasPromise, question) {
  const separators = [...clause.matchAll(/[,:]/g)];
  const followedByPromise = separators.find(match => matchesPromise(clause.slice(match.index + 1), entry, row));
  if (followedByPromise) return clause.slice(marker.index, followedByPromise.index).trim();
  if (!previousWasPromise || question) return null;

  const condition = clause.slice(marker.index).trim();
  // A colon just after the marker labels its content. Other separators can introduce a second action.
  const contentStart = marker.index + marker[0].length;
  const separator = separators.find(match => match.index > contentStart
    || (match.index === contentStart && match[0] !== ":"));
  if (!separator) return condition;
  const continuation = norm(clause.slice(separator.index + 1));
  if (separators.some(match => promiseWording.test(norm(clause.slice(match.index + 1))))) return null;
  if (/^(?:per\b|under the agreement\b|as (?:agreed|discussed|documented|specified)\b)/.test(continuation)) {
    return clause.slice(marker.index, separator.index).trim();
  }
  const label = norm(marker[0]);
  const nounQualifier = /^(?:pending|subject to|contingent on|conditional on|conditioned on)$/.test(label);
  const newClause = /\b(?:is|are|was|were|will|shall|would|should|can|could|must|has|have)\b/.test(continuation);
  return nounQualifier && !newClause ? condition : null;
}

function promiseConditions(entry, row) {
  const conditions = [];
  const pieces = entry.quote.split(sentenceBreak);
  let previousWasPromise = false;
  for (let index = 0; index < pieces.length; index += 2) {
    const clause = pieces[index];
    const question = pieces[index + 1]?.includes("?");
    let currentIsPromise = matchesPromise(clause, entry, row);
    const count = conditions.length;
    for (const marker of clause.matchAll(conditionMarker)) {
      const before = clause.slice(0, marker.index);
      const tiedToPromise = matchesPromise(before, entry, row)
        || (!question && conditionSubject(before, row, previousWasPromise));
      const condition = tiedToPromise ? clause.slice(marker.index).trim()
        : before.trim() ? null : leadingCondition(clause, marker, entry, row, previousWasPromise, question);
      if (condition) {
        conditions.push(condition);
        currentIsPromise = true;
        break;
      }
    }
    if (previousWasPromise && !question && count === conditions.length) {
      const labeled = /^\s*(?:condition|prerequisite|requirement)\s*:\s*(\S[\s\S]*)$/i.exec(clause);
      if (labeled) {
        conditions.push(labeled[1].trim());
        currentIsPromise = true;
      }
    }
    previousWasPromise = currentIsPromise;
  }
  return conditions;
}

function promisedAction(quote) {
  if (/\?|\b(?:not|never|maybe|might|instead of)\b/i.test(quote)) return null;
  return promiseWording.exec(norm(stripStop(quote)));
}

function explicitDestination(quote) {
  return /^(?:the agreed recipient is |the intended recipient is |the agreed destination is )(.+)$/
    .exec(norm(stripStop(quote)))?.[1];
}

function agreementBody(entry, row) {
  if (!entry || !hasText(row.owner) || !hasText(row.title) || !hasText(entry.speaker)) return null;
  const agreement = promisedAction(entry.quote);
  if (!agreement || !ownerActor(agreement[1], row.owner, entry.speaker)) return null;
  return beforeCondition(agreement[2]);
}

function targetEvidence(entry, row) {
  if (!entry || !hasText(row.owner) || !hasText(row.title)
      || /\?|\b(?:not|never|maybe|might|instead of)\b/i.test(entry.quote)) return false;
  const target = norm(row.intendedRecipient.name);
  if (explicitDestination(entry.quote) === target) return true;
  const { verb, item } = expectedAction(row);
  const body = agreementBody(entry, row);
  if (!body) return false;
  const action = verb + " " + item;
  if (["ask", "tell", "contact", "notify"].includes(verb) && item.startsWith(target + " ")) {
    return body === action || (body.startsWith(action + " ") && timeSuffix(body.slice(action.length + 1)));
  }
  if (!body.startsWith(action + " to ")) return false;
  const destination = body.slice(action.length + 4);
  return recipientTail(destination, [target])
    || (destination.startsWith(target + " by ") && timeSuffix(destination.slice(target.length + 4)));
}

function destinationAndTime(value) {
  for (const match of value.matchAll(/ /g)) {
    const suffix = value.slice(match.index + 1).replace(/^(?:on|by) /i, "");
    if (timeSuffix(suffix)) return { name: value.slice(0, match.index), time: suffix };
  }
  return { name: value, time: "" };
}

function namedAgreementDestination(entry, row) {
  if (/\?|\b(?:not|never|maybe|might|instead of)\b/i.test(entry.quote)) return null;
  const { verb, item } = expectedAction(row);
  const prefix = verb + " " + item + " to ";
  const body = agreementBody(entry, row);
  const declaration = explicitDestination(entry.quote);
  const name = declaration ?? (body?.startsWith(prefix) ? destinationAndTime(body.slice(prefix.length)).name : null);
  if (!name || /\b(?:or|for|before|after|and|if)\b/i.test(name)
      || /[.!?;:]/.test(name) || /^(?:the )?(?:client|customer|them|you|us)$/i.test(name)) return null;
  return name;
}

function ownerActor(actor, owner, speaker) {
  return norm(actor) === norm(owner) || (norm(actor) === "i" && norm(speaker) === norm(owner));
}

function deliveryDate(quote, sourceDate) {
  const explicit = calendarWords(quote);
  if (explicit.length) {
    return explicit.length === 1 && validDate(explicit[0]) && explicit[0] <= sourceDate ? explicit[0] : null;
  }
  const text = norm(quote);
  if (/\byesterday\b/.test(text)) {
    const date = new Date(sourceDate + "T00:00:00Z");
    date.setUTCDate(date.getUTCDate() - 1);
    return date.toISOString().slice(0, 10);
  }
  const weekday = days.findIndex(day => whole(day).test(text));
  if (weekday < 0) return sourceDate;
  const date = new Date(sourceDate + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() - weekday + 7) % 7);
  return date.toISOString().slice(0, 10);
}

function timeSuffix(value) {
  if (!value) return true;
  if (/^(?:on )?(?:\d{4}-\d{2}-\d{2}|[a-z]{3,9} \d{1,2},? \d{4})$/i.test(value)) {
    return calendarWords(value).length === 1 && validDate(calendarWords(value)[0]);
  }
  return /^(?:this morning|this afternoon|this evening)$/i.test(value)
    || new RegExp("^(?:on )?(?:" + days.join("|")
      + "|today|yesterday)(?: (?:morning|afternoon|evening))?$", "i").test(value);
}

function recipientTail(value, names) {
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    if (value === name) return true;
    if (value.startsWith(name + " ") && timeSuffix(value.slice(name.length + 1))) return true;
  }
  return false;
}

function expectedAction(row) {
  const [verb, ...rest] = norm(stripStop(row.title)).split(" ");
  let item = rest.join(" ");
  const name = row.intendedRecipient?.name;
  if (hasText(name) && item.endsWith(" to " + norm(name))) {
    item = item.slice(0, -(" to " + norm(name)).length);
  }
  return { verb, item, past: documentedActions.get(verb) };
}

function qualifyingDelivery(row, completion, entry, clientNames) {
  if (!entry || !validDate(entry.sourceDate) || !hasText(entry.speaker)
      || norm(entry.speaker) !== norm(completion.confirmedBy)
      || !/^[^.!?;\r\n]+[.!]?$/.test(entry.quote.trim().replace(/\b([A-Za-z])\.(?=[A-Za-z]\.\s|\s\d)/g, "$1"))
      || notProof.test(entry.quote)
      || /\b(?:to (?:our |an? |the )?internal reviewer|for (?:review|feedback|approval))\b/i.test(entry.quote)) {
    return null;
  }

  const target = row.intendedRecipient;
  const { verb, item, past } = expectedAction(row);
  if (!item || !past) return null;
  if (norm(row.owner) === "unassigned") return null;
  if (completion.proofType === "owner_confirmation" && norm(entry.speaker) !== norm(row.owner)) return null;
  const quote = norm(stripStop(entry.quote));
  const deliveryOn = deliveryDate(quote, entry.sourceDate);
  if (!deliveryOn) return null;
  const sender = new RegExp("^(.+?) " + past + " " + escapeRegex(item) + "(?: (.+))?$", "i").exec(quote);

  if (target.kind === "none") {
    return completion.proofType === "owner_confirmation" && completion.recipient === null
      && !needRecipient.test(row.title) && sender && ownerActor(sender[1], row.owner, entry.speaker)
      && timeSuffix(sender[2]) ? deliveryOn : null;
  }
  if (target.kind !== "recipient" || !hasText(completion.recipient)
      || norm(completion.recipient) !== norm(target.name)) return null;
  const names = [norm(target.name)];
  if (target.party === "client" && clientNames.size === 1 && clientNames.has(norm(target.name))) {
    names.push("the client", "the customer");
  }

  if (sender && ownerActor(sender[1], row.owner, entry.speaker)) {
    const to = /^to (.+)$/.exec(sender[2] ?? "");
    if (to && recipientTail(to[1], names) && !/\bfor (?:review|feedback|approval)\b/i.test(to[1])) return deliveryOn;
    if (["ask", "tell", "contact", "notify"].includes(verb)
        && whole(norm(target.name)).test(item) && timeSuffix(sender[2])) return deliveryOn;
  }

  const receipt = new RegExp("^(.+?) received " + escapeRegex(item) + "(?: (.+))?$", "i").exec(quote);
  if (receipt && names.includes(receipt[1]) && timeSuffix(receipt[2])) return deliveryOn;
  return null;
}

const denialWords = /\b(?:not|never|no longer)\b|\b[\p{L}]+n['’]t\b/iu;
const hedgeWords = /\b(?:maybe|might|should|would|could|hope|try|probably|i think)\b/i;
const proofWarning = /\?|['’]ll\b|\b(?:will|going to|about to|tomorrow|later|next week|drafts?|review|internal|about|regarding|another|different)\b/i;
const failureWords = /\b(?:bounced|failed|wrong|undo|recalled)\b/i;
const deliveryWords = /\b(?:sent|emailed|mailed|delivered|submitted|shared|forwarded|gave|handed|received|got|has|have|included|landed|went out|arrived|provided|transmitted|distributed|presented|issued)\b/i;
const deliveryReference = /\b(?:deliver(?:ed|y)?|receiv(?:e|ed)|get|got|send|sent|email(?:ed)?|have|has|reach(?:ed)?|attach(?:ed)?|arriv(?:e|ed)|inbox|provided|shared)\b/i;
const agreementWords = /\b(?:agree|agreed|works|instead|move|moved|change|changed|confirmed)\b/i;
const cancelWords = /\b(?:cancel|cancelled|drop|no longer need|called off|never mind)\b/i;
const unnamedSpeaker = /^(?:the )?(?:unassigned|unknown|unnamed|anonymous|speaker \d+|someone|somebody|a person|a representative|team|client|customer|vendor|recipient|owner)(?:\b|$)/i;

function sourcedSentences(text) {
  // A semicolon may join contradictory clauses of the very same statement.
  return text.split(/(?<=[.!?])\s+|\r?\n/).map(sentence => sentence.trim()).filter(Boolean);
}

const noteHeaders = /^(Source ID|Label|Date|Speaker|From|To|Cc|Bcc|Subject|Sent|Message-ID|Reply-To):[ \t]*(.*)$/i;
const speakerLine = /^([\p{L}][\p{L}\p{M}\p{N}.'’-]*(?: +[\p{L}\p{M}\p{N}.'’-]+)*):[ \t]*(\S.*)$/u;

function noteSpeaker(value) {
  const display = value.trim();
  if (!display || /[<>@&,;/]|\b(?:and|or)\b/i.test(display)) return null;
  return namedSpeaker(display) && /\p{L}/u.test(display) ? display : null;
}

function fromSpeaker(value) {
  const address = /^(.*?)\s*<[^<>@\s]+@[^<>@\s]+>$/.exec(value);
  const display = address ? address[1].trim() : value.trim();
  return noteSpeaker(display.replace(/^"([^"]+)"$/, "$1"));
}

function originalNote(text) {
  const lines = text.split(/\r?\n/);
  const headers = new Map();
  let start = 0;
  let values;
  for (const line of lines) {
    if (values && /^[ \t]+\S/.test(line)) {
      values[values.length - 1] += " " + line.trim();
    } else {
      const header = noteHeaders.exec(line.trim());
      if (!header) break;
      const [, field, value] = header;
      const key = field.toLowerCase();
      if (!headers.has(key)) headers.set(key, []);
      values = headers.get(key);
      values.push(value.trim());
    }
    start++;
  }
  const speakers = [
    ...(headers.get("speaker") ?? []).map(noteSpeaker),
    ...(headers.get("from") ?? []).map(fromSpeaker),
  ];
  const headerSpeaker = speakers.length && speakers.every(speaker => speaker && norm(speaker) === norm(speakers[0]))
    ? speakers[0] : null;
  const body = lines.slice(start).filter(line => line.trim()).map(line => {
    const cleaned = line.trim();
    const header = noteHeaders.exec(cleaned);
    const local = !header && speakerLine.exec(cleaned);
    return { text: local ? local[2] : cleaned, speaker: local ? noteSpeaker(local[1]) : null,
      labeled: !!local, innerHeader: /^(?:speaker|from)$/i.test(header?.[1] ?? "") };
  });
  const mixed = body.some(line => line.innerHeader
    || (line.labeled && (!line.speaker || norm(line.speaker) !== norm(headerSpeaker ?? ""))));
  const occurrences = body.flatMap(line => sourcedSentences(line.text).map(quote =>
    ({ quote, speaker: line.labeled ? line.speaker : mixed ? null : headerSpeaker })));
  const ids = headers.get("source id") ?? [];
  const dates = headers.get("date") ?? [];
  const ambiguous = new Set(ids).size > 1 || new Set(dates).size > 1;
  return { id: ids[0], date: dates[0], occurrences, ambiguous };
}

function evidenceOccurrences(origin) {
  return origin.occurrences ?? sourcedSentences(origin.text).map(quote => ({ quote, speaker: origin.speaker }));
}

function noteQuoteOccurrences(entry, note) {
  if (note.ambiguous || (note.id && note.id !== entry.sourceId)
      || (note.date && note.date !== entry.sourceDate)) return [];
  return note.occurrences.filter(({ quote }) => quote === entry.quote);
}

function originalNoteAttributes(entry, evidence) {
  if (!evidence?.notes.length) return true;
  if (!entry || !validDate(entry.sourceDate) || !namedSpeaker(entry.speaker)) return false;
  const occurrences = evidence.notes.flatMap(note => noteQuoteOccurrences(entry, note));
  return occurrences.length > 0 && occurrences.every(({ speaker }) =>
    speaker && norm(speaker) === norm(entry.speaker));
}

function sourcedQuote(entry, evidence) {
  const source = evidence.sources?.get(entry.sourceId);
  if (evidence.sources && (!source || source.date !== entry.sourceDate || source.speaker !== entry.speaker)) return [];
  const original = evidence.notes.filter(note => noteQuoteOccurrences(entry, note).some(({ speaker }) =>
    !speaker || (hasText(entry.speaker) && norm(speaker) === norm(entry.speaker))));
  if (evidence.notes.length && !original.length) return [];
  const sourceContext = source && evidence.notes.length ? originalNote(source.text) : source;
  if (sourceContext && !evidenceOccurrences(sourceContext).some(({ quote }) => quote === entry.quote)) return [];
  return [...original, ...(sourceContext ? [sourceContext] : [])];
}

const attributionQuestion = "The original note must identify the speaker of this exact quote. Who said it and when?";

function namedSpeaker(value) {
  return hasText(value) && !unnamedSpeaker.test(norm(value));
}

function recipientSpeaker(row, value) {
  if (!namedSpeaker(value) || row.intendedRecipient?.kind !== "recipient"
      || !hasText(row.intendedRecipient.name)) return false;
  const affiliation = /^(.*?) (?:at|from|of) (.+)$/.exec(norm(value));
  return !!affiliation && namedSpeaker(affiliation[1])
    && affiliation[2] === norm(row.intendedRecipient.name);
}

function eligibleDeliverySpeaker(row, completion, entry, history, clientNames, evidence) {
  if (!namedSpeaker(entry.speaker)) return false;
  const speaker = norm(entry.speaker);
  if (speaker === norm(row.owner)) return true;
  if (completion.proofType === "owner_confirmation") return false;
  if (recipientSpeaker(row, entry.speaker)) return true;
  // A legacy confirmer remains eligible only with independently supported earlier proof.
  return [...history.values()].some(earlier =>
    earlier.id !== entry.id && validDate(earlier.sourceDate) && earlier.sourceDate <= entry.sourceDate
    && namedSpeaker(earlier.speaker) && norm(earlier.speaker) === speaker
    && originalNoteAttributes(earlier, evidence)
    && sourcedQuote(earlier, evidence).length && qualifyingDelivery(row, completion, earlier, clientNames));
}

function firstPromiseDate(row, history) {
  const dates = [];
  for (const entry of history.values()) {
    if (!validDate(entry.sourceDate)) continue;
    const pieces = entry.quote.split(sentenceBreak);
    for (let index = 0; index < pieces.length; index += 2) {
      const clause = pieces[index];
      const promise = promiseWording.exec(norm(clause));
      const { verb } = expectedAction(row);
      const matchingAction = promise && hasText(entry.speaker) && ownerActor(promise[1], row.owner, entry.speaker)
        && verb && promise[2].startsWith(verb + " ") && promisedItem(row, promise[2]);
      if (!pieces[index + 1]?.includes("?") && (matchesPromise(clause, entry, row) || matchingAction)) {
        dates.push(entry.sourceDate);
        break;
      }
    }
  }
  return dates.sort()[0];
}

function itemName(row) {
  return expectedAction(row).item.replace(/^(?:the|an?) /, "");
}

function sourcedWarning(row, text) {
  const name = itemName(row);
  const withoutItem = name ? norm(text).replace(whole(name), "") : norm(text);
  return proofWarning.test(text) || /\bplans? to\b/.test(withoutItem);
}

function itemPhrases(row) {
  const item = itemName(row);
  if (!item) return [];
  const words = item.split(" ");
  // Permit the common qualifier in a compound item such as "Acme final budget".
  return [item, ...words.slice(1).map((_word, index) =>
    [...words.slice(0, index + 1), "final", ...words.slice(index + 1)].join(" "))];
}

function promisedItem(row, text) {
  return itemPhrases(row).some(item => whole(item).test(norm(text)));
}

function directItemPositions(row, statement, deadline = false) {
  const boundary = new RegExp("^(?:$|[.!?,;:]|(?:on|at|to|from|over|via|for|in|with|today|yesterday|this|"
    + "by|now|immediately|already|after|before|while|when|was|were|is|are|has|have|had|"
    + days.map(norm).join("|") + "|" + months.map(norm).join("|") + ")\\b)");
  const firstDeliveryWord = new RegExp("^" + deliveryWords.source, "i");
  return itemPhrases(row).flatMap(phrase => [...statement.matchAll(new RegExp(whole(phrase).source, "gu"))])
    .filter(match => {
      const prefix = statement.slice(0, match.index);
      const suffix = statement.slice(match.index + match[0].length).trimStart();
      const qualifier = /\b(for|about|regarding|concerning|of) (?:the |an? )?(?:final )?$/.exec(prefix);
      if (qualifier) {
        const lead = prefix.slice(0, qualifier.index).trim();
        const lastWord = lead.split(" ").at(-1);
        const datesAgreement = agreementWords.test(lastWord) || days.some(day => norm(day) === lastWord)
          || (/\b\d{4}$/.test(lead) && calendarWords(lead).length);
        if (!deadline || qualifier[1] !== "for" || !datesAgreement) return false;
      }
      return boundary.test(suffix) || firstDeliveryWord.test(suffix)
        || (deadline && /^(?:deadline|date)\b/.test(suffix));
    });
}

function agreedRecipientNames(row, clientNames) {
  const target = row.intendedRecipient;
  if (target?.kind !== "recipient" || !hasText(target.name)) return [];
  const name = norm(target.name);
  if (/\b(?:and|or)\b|[,/&+]/i.test(name)
      || /^(?:the )?(?:client|customer|them|you|us)$/i.test(name)) return [];
  const names = [name];
  if (target.party === "client" && clientNames.size === 1 && clientNames.has(name)) {
    names.push("the client", "the customer");
  }
  return names;
}

function hasAgreedRecipient(text, names) {
  return names.some(name => whole(name).test(norm(text)));
}

function alternativeDestination(text, names) {
  return [...norm(text).matchAll(/\bto ([^.!?;,]+)/g)].some(([, tail]) =>
    !names.some(name => tail === name || tail.startsWith(name + " ") || tail.startsWith(name + "'")
      || tail.startsWith(name + "’"))
    && !/^(?:(?:an?|the) (?:email|inbox|message)\b|\d{4}-\d{2}-\d{2}\b)/.test(tail)
    && !days.some(day => tail === norm(day) || tail.startsWith(norm(day) + " "))
    && !months.some(month => tail.startsWith(norm(month) + " ")));
}

function mixedProof(text, row, names, commitments) {
  const statement = norm(text);
  const recipientIsSender = names.some(name => whole("from " + name).test(statement));
  // Coordinated items or destinations cannot prove one agreed delivery unambiguously.
  if (recipientIsSender || /\b(?:and|or)\b|[;&/+]/i.test(text) || alternativeDestination(text, names)) return true;
  if (commitments.some(other => other !== row && hasText(other?.title)
      && itemName(other) && !whole(itemName(other)).test(itemName(row))
      && promisedItem(other, text))) return true;
  if (commitments.some(other => other !== row && hasText(other?.intendedRecipient?.name)
      && !names.includes(norm(other.intendedRecipient.name))
      && other.intendedRecipient.name.length > 2
      && whole(norm(other.intendedRecipient.name)).test(norm(text)))) return true;

  const dativeVerbs = /\b(?:emailed|mailed|sent|gave|handed)\s+/g;
  return [...statement.matchAll(dativeVerbs)].some(verb => {
    const start = verb.index + verb[0].length;
    const item = directItemPositions(row, statement.slice(start))[0];
    if (!item) return false;
    const recipient = statement.slice(start, start + item.index).replace(/[, ]+$/, "")
      .replace(/(?:^| )(?:the|an?|my|our|your|final)(?: (?:the|an?|my|our|your|final))*$/, "").trim();
    return !!recipient && !hasAgreedRecipient(recipient, names)
      && !/^(?:directly|over|out)$/.test(recipient) && !timeSuffix(recipient);
  });
}

function deliveryOrReceipt(text, names) {
  if (deliveryWords.test(text.replace(/\b(?:has|have)\b/gi, ""))) return true;
  const quote = norm(text);
  return names.some(name => new RegExp("^" + escapeRegex(name)
    + "(?:['’]s (?:inbox|email address))? (?:has|have)\\b", "i").test(quote));
}

function sourceBackedDelivery(row, completion, entry, history, clientNames, evidence, commitments) {
  const names = agreedRecipientNames(row, clientNames);
  const promiseOn = firstPromiseDate(row, history);
  if (!names.length || norm(row.owner) === "unassigned" || !promiseOn || entry.sourceDate < promiseOn
      || !sourcedQuote(entry, evidence).length
      || !eligibleDeliverySpeaker(row, completion, entry, history, clientNames, evidence)
      || !directItemPositions(row, norm(entry.quote)).length || !hasAgreedRecipient(entry.quote, names)
      || !deliveryOrReceipt(entry.quote, names)
      || denialWords.test(entry.quote) || hedgeWords.test(entry.quote) || sourcedWarning(row, entry.quote)
      || failureWords.test(entry.quote) || mixedProof(entry.quote, row, names, commitments)) return null;
  const deliveredOn = deliveryDate(entry.quote, entry.sourceDate);
  return deliveredOn && deliveredOn >= promiseOn ? deliveredOn : null;
}

function deniesReceiptForAnotherParty(text, names) {
  const denial = /^(?:actually[:,]?\s+)?(.+?) (?:(?:(?:did|do|does|has|have|had) )?(?:not|never|no longer)|(?:didn|don|doesn|hasn|haven|hadn)['’]t) (?:ever )?(?:receiv(?:e|ed)|get|got|have|has)\b/;
  const subject = denial.exec(norm(text))?.[1];
  if (!subject || /\b(?:is|are|was|were|been)$/.test(subject)) return false;
  return !/^(?:i|we|they|it|he|she|you)$/.test(subject) && !hasAgreedRecipient(subject, names);
}

function deliveryDenial(text, row, names, coreference) {
  if (text.includes("?") || !(denialWords.test(text) || failureWords.test(text))
      || alternativeDestination(text, names) || deniesReceiptForAnotherParty(text, names)) return false;
  const reference = deliveryReference.test(text) || failureWords.test(text);
  if (promisedItem(row, text) && reference) return true;
  return coreference && reference && /^(?:actually[:,]?\s+)?(?:it|that|this|(?:the|that|this) (?:delivery|email|message|attachment))\b/i.test(text);
}

function sourcedRetraction(row, history, entry, clientNames, evidence) {
  const names = agreedRecipientNames(row, clientNames);
  for (const origin of sourcedQuote(entry, evidence)) {
    const sentences = evidenceOccurrences(origin).map(({ quote }) => quote);
    const proofIndex = sentences.indexOf(entry.quote);
    for (const [index, sentence] of sentences.entries()) {
      if (index === proofIndex) continue;
      const between = sentences.slice(Math.min(index, proofIndex) + 1, Math.max(index, proofIndex));
      const coreference = !between.some(other => deliveryReference.test(other));
      if (deliveryDenial(sentence, row, names, coreference)) return sentence;
    }
  }

  const position = [...history.keys()].indexOf(entry.id);
  const laterEntries = [...history.values()].filter((later, index) =>
    validDate(later.sourceDate) && (later.sourceDate > entry.sourceDate
      || later.sourceDate === entry.sourceDate && index > position)
    && sourcedQuote(later, evidence).length);
  const laterSources = [...evidence.notes, ...(evidence.sources?.values() ?? [])].filter(note =>
    validDate(note.date) && note.date > entry.sourceDate).flatMap(note =>
    evidenceOccurrences(note).map(({ quote, speaker }) =>
      ({ sourceId: note.id, quote, sourceDate: note.date, speaker })));
  return [...laterEntries, ...laterSources].find(later =>
    deliveryDenial(later.quote, row, names, false)
    && eligibleDeliverySpeaker(row, { proofType: "delivery", confirmedBy: later.speaker,
      recipient: row.intendedRecipient.name }, later, history, clientNames, evidence))?.quote;
}

function sourcedDueChange(entry, row, evidence) {
  if (!evidence || !validDate(entry.sourceDate) || !namedSpeaker(entry.speaker)
      || (norm(entry.speaker) !== norm(row.owner) && !recipientSpeaker(row, entry.speaker))
      || !sourcedQuote(entry, evidence).length || !directItemPositions(row, norm(entry.quote), true).length
      || !agreementWords.test(entry.quote) || denialWords.test(entry.quote) || hedgeWords.test(entry.quote)
      || sourcedWarning(row, entry.quote) || /\b(?:today|tentative|proposed|offer|request)\b/i.test(entry.quote)) return [];
  const receipt = /\b(?:confirm(?:ed)? receipt|receiv(?:e|ed)|sent|emailed)\b/i;
  const deadline = /\b(?:due|deadline|date|schedule|move|moved|change|changed|instead)\b/i;
  if (receipt.test(entry.quote) && !deadline.test(entry.quote)) return [];
  const replacement = /\bfrom\s+.+?\s+to\s+(.+)$/i.exec(entry.quote);
  return datedWords(replacement?.[1] ?? entry.quote, entry.sourceDate);
}

function conditionProof(condition, entry, row, deliveryOn) {
  if (!entry || !hasText(entry.speaker) || !validDate(entry.sourceDate) || notProof.test(entry.quote)) return false;
  const promised = norm(condition.text).replace(/^(?:if|provided that|once|after) /, "");
  const assertion = /^([\p{L}\p{N} .&'-]+?) (approves|signs|agrees|confirms|clears)(?: (.+))?$/u.exec(promised);
  if (!assertion || /\b(?:and|or)\b/i.test(promised)) return false;
  const [, actor, verb, object] = assertion;
  const verbs = { approves: "approved", signs: "signed", agrees: "agreed", confirms: "confirmed", clears: "cleared" };
  const statement = new RegExp("^" + escapeRegex(actor) + " " + verbs[verb] + "(?: (.+))?$")
    .exec(norm(stripStop(entry.quote)));
  if (!statement) return false;
  const [, tail = ""] = statement;
  const [description, retrospective] = tail.split(" before ");
  const { item, past } = expectedAction(row);
  const statedObject = description.replace(/\s*(?:on )?(?:today|yesterday)$/i, "");
  if (!statedObject || statedObject !== (object || item)) return false;
  if (!deliveryOn) return true;
  if (retrospective) {
    const expected = new RegExp("^" + escapeRegex(norm(row.owner)) + " " + past + " (?:it|"
      + escapeRegex(item) + ") on (.+)$", "i").exec(retrospective);
    return !!expected && datedWords(expected[1], null).length === 1
      && datedWords(expected[1], null)[0] === deliveryOn && entry.sourceDate >= deliveryOn;
  }
  return entry.sourceDate < deliveryOn;
}

function diagnostic(row, field, reason, warning = false) {
  return { row, field, reason, warning };
}

function report(findings) {
  for (const { row, field, reason, warning } of findings) {
    const safeRow = row.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/gu, " ");
    process.stderr.write((warning ? "Warning " : "") + safeRow + " " + field + ": " + reason + "\n");
  }
}

function legacyList(text) {
  if (text.length > 240000 || Buffer.byteLength(text, "utf8") > 240000) {
    throw new InputError("Desk file exceeds its 240,000 character or byte limit.");
  }
  const list = parseLedgerJson(text);
  if (!isRecord(list) || list.format !== "executive-operating-desk" || !equivalentInteger(list.version, 1)
      || !Array.isArray(list.commitments) || list.commitments.length < 1 || list.commitments.length > 12) {
    throw new InputError("Expected a Desk v1 export with 1 to 12 rows.");
  }
  list.commitments.forEach((row, index) => {
    const rowLabel = "desk[" + index + "]";
    if (!isRecord(row)) throw new InputError(rowLabel + " row: Expected an object.");
    const checks = {
      owner: hasText(row.owner, 80), title: hasText(row.title, 240),
      due: row.due === null || validDate(row.due), status: deskStatuses.includes(row.status),
      history: Array.isArray(row.history) && row.history.length >= 1 && row.history.length <= 80,
    };
    for (const [field, ok] of Object.entries(checks)) {
      if (!ok) throw new InputError(rowLabel + " " + field + ": Invalid Desk field.");
    }
    row.history.forEach((entry, position) => {
      for (const [field, limit] of [["label", 160], ["quote", 240], ["effect", 400]]) {
        if (!isRecord(entry) || !hasText(entry[field], limit)) {
          throw new InputError(rowLabel + " history[" + position + "]." + field + ": Invalid Desk history field.");
        }
      }
    });
  });
  return list;
}

function legacySnapshots(list, findings) {
  const snapshots = new Map();
  if (list.deskSources === undefined) return snapshots;
  if (!Array.isArray(list.deskSources)) {
    findings.push(diagnostic("list", "deskSources", "Expected an array of Desk exports."));
    return snapshots;
  }
  for (const [index, entry] of list.deskSources.entries()) {
    const field = "deskSources[" + index + "]";
    if (!isRecord(entry) || typeof entry.sha256 !== "string" || !hashPattern.test(entry.sha256)
        || !hasText(entry.text) || digest(entry.text) !== entry.sha256 || snapshots.has(entry.sha256)) {
      findings.push(diagnostic("list", field, "Expected unique Desk text with a matching SHA-256."));
      continue;
    }
    try {
      snapshots.set(entry.sha256, legacyList(entry.text));
    } catch (error) {
      findings.push(diagnostic("list", field, error.message));
    }
  }
  return snapshots;
}

function legacyOrigin(row, snapshots, origins, add) {
  const hasOrigin = row.deskSourceHash !== undefined || row.deskRowIndex !== undefined;
  if (!hasOrigin) return null;
  if (typeof row.deskSourceHash !== "string" || !(typeof row.deskRowIndex === "number"
      || JSON.isRawJSON(row.deskRowIndex))) {
    add("deskSourceHash", "Expected a Desk source hash and numeric row index.");
    return null;
  }
  const source = snapshots.get(row.deskSourceHash);
  const index = Number(JSON.isRawJSON(row.deskRowIndex) ? row.deskRowIndex.rawJSON : row.deskRowIndex);
  const original = source?.commitments[index];
  const rowId = importedId(row.deskSourceHash, index);
  if (!original || !Number.isSafeInteger(index) || index < 0 || !equivalentInteger(row.deskRowIndex, index)
      || row.id !== rowId || origins.has(rowId)) {
    add("deskSourceHash", "Expected a unique stable reference to an original Desk row.");
    return null;
  }
  origins.add(rowId);
  return original;
}

function readSourceList(value) {
  if (!isRecord(value) || !Array.isArray(value.sources)) {
    throw new InputError("sources: Expected an object with a sources array.");
  }
  const sources = new Map();
  for (const source of value.sources) {
    if (!isRecord(source) || !hasText(source.id) || typeof source.text !== "string"
        || (source.date !== undefined && source.date !== null && !validDate(source.date))
        || !optionalText(source.speaker) || sources.has(source.id)) {
      throw new InputError("sources: Expected unique source IDs, text and valid optional dates and speakers.");
    }
    sources.set(source.id, source);
  }
  return sources;
}

function checkHistory(row, sources, add) {
  const history = new Map();
  if (!Array.isArray(row.history) || row.history.length === 0) {
    add("history", "Expected at least one source entry.");
    return history;
  }
  const events = new Set();
  for (const [index, entry] of row.history.entries()) {
    const field = "history[" + index + "]";
    if (!isRecord(entry) || !hasText(entry.id) || !hasText(entry.sourceId) || !hasText(entry.label)
        || !hasText(entry.quote) || !hasText(entry.effect) || !optionalText(entry.speaker)
        || (entry.sourceDate !== null && !validDate(entry.sourceDate))) {
      add(field, "Expected text fields, an ID, and a calendar source date or null.");
      continue;
    }
    const event = JSON.stringify([entry.sourceId, entry.quote]);
    if (history.has(entry.id) || events.has(event)) {
      add(field, "Duplicate history ID or repeated source and quote.");
      continue;
    }
    history.set(entry.id, entry);
    events.add(event);
    if (!sources) continue;
    const source = sources.get(entry.sourceId);
    if (!source?.text.includes(entry.quote)) add(field + ".quote", "Exact quote missing from its named source.");
    if (source?.date !== undefined && source.date !== entry.sourceDate) {
      add(field + ".sourceDate", "Date differs from the named source.");
    }
    if (source?.speaker !== undefined && source.speaker !== (entry.speaker ?? null)) {
      add(field + ".speaker", "Speaker differs from the named source.");
    }
  }
  return history;
}

function checkDue(row, history, original, evidence, add) {
  const claims = dueClaims([...history.values()], row, evidence);
  if (row.due === null) {
    if (row.dueEvidenceId !== null) add("dueEvidenceId", "A blank due date uses a null evidence ID.");
    const reopened = original?.status === "Completed" && row.status === "Open" && row.completion === null;
    if (row.status !== "Unresolved" && !reopened && currentDueDates(claims).size > 1) {
      add("status", "Conflicting due dates need an Unresolved row.");
    }
    return;
  }
  if (!validDate(row.due)) {
    add("due", "Expected a real YYYY-MM-DD date or null.");
    return;
  }
  if (row.dueEvidenceId === null && original?.due === row.due) {
    add("due", "Unverified Desk date matches the original export.", true);
    return;
  }
  const cited = claims.find(claim => claim.entry.id === row.dueEvidenceId);
  if (cited?.unattributed) {
    add("dueEvidenceId", attributionQuestion + " Keep the previously established deadline.");
    return;
  }
  if (!cited || cited.dates.length !== 1 || cited.dates[0] !== row.due) {
    add("dueEvidenceId", "The linked quote does not support this calendar deadline.");
  }
  const candidates = currentDueDates(claims);
  if (candidates.size > 1) add("due", "Conflicting dates need a blank due date and an Unresolved row.");
  if (candidates.size === 1 && !candidates.has(row.due)) add("due", "The current date differs from the agreed change.");
}

function checkRecipient(row, history, add) {
  const target = row.intendedRecipient;
  if (!isRecord(target) || !["recipient", "none", "unknown"].includes(target.kind)) {
    add("intendedRecipient", "Expected recipient, none or unknown.");
    return false;
  }
  if (target.kind === "recipient") {
    if (!hasText(target.name) || !(target.party === null || parties.includes(target.party))
        || !["source", "caller"].includes(target.basis)) {
      add("intendedRecipient", "Expected an agreed name, party or null, and source or caller basis.");
      return false;
    }
    if (target.basis === "source" && !targetEvidence(history.get(target.evidenceId), row)) {
      add("intendedRecipient.evidenceId", "The linked quote does not name this recipient.");
      return false;
    }
    if (row.status === "Completed" && hasText(row.title) && hasText(row.owner)) {
      const conflict = Array.from(history.values()).some(entry => {
        const stated = namedAgreementDestination(entry, row);
        return stated !== null && stated !== norm(target.name);
      });
      if (conflict) {
        add("intendedRecipient", "A commitment quote names a different recipient. Clarify the agreed destination.");
        return false;
      }
    }
  } else if (target.name != null || target.party != null) {
    add("intendedRecipient", "Only a known recipient can carry a name or party.");
    return false;
  }
  return true;
}

function checkCompletion(row, history, canCheckRecipient, clientNames, evidence, commitments, add) {
  if (row.completion === null) {
    if (row.status === "Completed") add("completion", "Completed requires dated proof and a named confirmer.");
    return null;
  }
  const record = row.completion;
  if (!isRecord(record) || !hasText(record.confirmedBy) || !hasText(record.evidenceId)
      || !["delivery", "owner_confirmation"].includes(record.proofType)
      || !(record.recipient === null || hasText(record.recipient))) {
    add("completion", "Expected a named confirmer, evidence ID, proof type and recipient or null.");
    return null;
  }
  if (!canCheckRecipient) return null;
  const entry = history.get(record.evidenceId);
  const needsAttribution = record.proofType === "delivery" || row.intendedRecipient.kind === "recipient";
  if (needsAttribution && !originalNoteAttributes(entry, evidence)) {
    add("completion.evidenceId", attributionQuestion + " Keep the promise Open.");
    return null;
  }
  if (!entry || !validDate(entry.sourceDate)) {
    add("completion.evidenceId", "Link a dated proof quote in this row.");
    return null;
  }
  if (!hasText(entry.speaker) || norm(entry.speaker) !== norm(record.confirmedBy)) {
    add("completion.confirmedBy", "Use the named speaker of the linked proof.");
    return null;
  }
  const target = row.intendedRecipient;
  if (target.kind === "unknown" || (target.kind === "recipient" && (!hasText(record.recipient)
      || norm(record.recipient) !== norm(target.name)))) {
    add("completion.recipient", "Proof must name the agreed recipient.");
    return null;
  }
  const sourcedDelivery = evidence && target.kind === "recipient" && deliveryActions.split("|").includes(expectedAction(row).verb);
  const deliveryOn = sourcedDelivery
    ? sourceBackedDelivery(row, record, entry, history, clientNames, evidence, commitments)
    : qualifyingDelivery(row, record, entry, clientNames);
  if (!deliveryOn) add("completion.evidenceId", "The quote does not confirm the exact delivery or action."
    + (sourcedDelivery ? " Keep the promise Open and ask for dated, attributed proof." : ""));
  if (deliveryOn && row.status === "Completed") {
    const disputed = sourcedDelivery ? sourcedRetraction(row, history, entry, clientNames, evidence)
      : laterRetraction(row, history, entry, clientNames);
    if (disputed) {
      const reason = sourcedDelivery ? "A conflicting or later dated quote disputes this delivery. Keep both quotes and mark the row Unresolved: "
        + JSON.stringify(disputed) : "A later dated quote disputes this delivery. Keep both quotes.";
      add("completion.evidenceId", reason);
    }
  }
  return deliveryOn;
}

function cancellationRefersToItem(row, quote) {
  const normalized = norm(quote);
  const clauses = normalized.replace(/\bnever mind about\b/g, "never mind")
    .split(/\b(?:before|after|while|because|when|until|once|but|about|regarding|for)\b|[,;:]/);
  return clauses.some(clause => cancelWords.test(clause) && directItemPositions(row, clause).length
    && !(/\bdrop\b/.test(clause) && /\b(?:at|off|by|in|into|on|to)\b/.test(clause)));
}

function checkCancellation(row, history, evidence, add) {
  if (row.status !== "Cancelled") return;
  if (row.completion !== null) add("completion", "A cancelled promise has no delivery completion.");
  const entry = history.get(row.cancellationEvidenceId);
  if (!originalNoteAttributes(entry, evidence)) {
    add("cancellationEvidenceId", attributionQuestion + " Keep the promise Open.");
    return;
  }
  const promiseOn = firstPromiseDate(row, history);
  const phrase = entry?.quote.replace(/\b(?:no longer need|never mind)\b/gi, "");
  if (!entry || !evidence || !validDate(entry.sourceDate) || (promiseOn && entry.sourceDate < promiseOn)
      || !recipientSpeaker(row, entry.speaker) || norm(entry.speaker) === norm(row.owner)
      || !sourcedQuote(entry, evidence).length || !cancellationRefersToItem(row, entry.quote)
      || hedgeWords.test(phrase) || denialWords.test(phrase) || proofWarning.test(phrase)
      || /\b(?:and|or|if|unless|pending)\b/.test(norm(phrase))
      || /\bno longer need to\b/i.test(entry.quote)) {
    add("cancellationEvidenceId", "Link a dated cancellation quote for this item from a named person on the recipient's side. Otherwise keep the promise Open and ask the recipient.");
  }
}

function laterRetraction(row, history, entry, clientNames) {
  const { verb, item, past } = expectedAction(row);
  const target = row.intendedRecipient;
  const recipients = hasText(target.name) ? [norm(target.name)] : [];
  if (target.party === "client" && clientNames.size === 1) recipients.push("the client", "the customer");
  const negation = new RegExp("^(.+?) (?:(?:actually )?(?:did not|didn't|never) " + verb
    + "|(?:has not|have not|hasn't|haven't) " + past + ") " + escapeRegex(item) + "(?: (.+))?$", "i");
  const nonreceipt = new RegExp("^(.+?) (?:(?:did not|didn't|never) receive"
    + "|(?:has not|have not|hasn't|haven't) received) " + escapeRegex(item) + "(?: (.+))?$", "i");
  const position = [...history.keys()].indexOf(entry.id);
  return [...history.values()].some((later, index) => {
    if (!validDate(later.sourceDate) || later.sourceDate < entry.sourceDate
        || (later.sourceDate === entry.sourceDate && index <= position)
        || !hasText(later.speaker) || later.quote.includes("?")) return false;
    const quote = norm(stripStop(later.quote));
    const receipt = nonreceipt.exec(quote);
    if (receipt && recipients.includes(receipt[1]) && timeSuffix(receipt[2])) return true;
    const match = negation.exec(quote);
    if (!match || !ownerActor(match[1], row.owner, later.speaker)) return false;
    if (target.kind === "none") return timeSuffix(match[2]);
    const to = /^to (.+)$/.exec(match[2] ?? "");
    return !!to && recipientTail(to[1], recipients);
  });
}

function checkConditions(row, history, deliveryOn, add) {
  if (!Array.isArray(row.conditions)) {
    add("conditions", "Expected an array of conditions.");
    return;
  }
  const conditions = [];
  for (const [index, condition] of row.conditions.entries()) {
    const field = "conditions[" + index + "]";
    if (!isRecord(condition) || !hasText(condition.text) || !hasText(condition.evidenceId)
        || !(condition.metEvidenceId === null || hasText(condition.metEvidenceId))) {
      add(field, "Expected exact condition text, its evidence ID and a proof ID or null.");
      continue;
    }
    const original = history.get(condition.evidenceId);
    if (!original?.quote.includes(condition.text)) {
      add(field + ".evidenceId", "The linked quote must contain the exact condition.");
    }
    conditions.push(condition);
    if (condition.metEvidenceId === null && row.status !== "Completed") continue;
    const proof = history.get(condition.metEvidenceId);
    if (!conditionProof(condition, proof, row, deliveryOn)) {
      add(field + ".metEvidenceId", "Condition lacks qualifying proof that it was met before delivery.");
    }
  }
  if (row.status !== "Completed") return;
  for (const entry of history.values()) {
    for (const condition of promiseConditions(entry, row)) {
      if (!conditions.some(item => item.evidenceId === entry.id
          && item.text === condition)) {
        add("conditions", "Record and prove the condition in the commitment quote.");
      }
    }
  }
}

function checkList(list, sources, notes = []) {
  if (!isRecord(list) || list.format !== "commitment-ledger" || !equivalentInteger(list.version, 1)
      || !Array.isArray(list.commitments)) {
    return [diagnostic("list", "format", "Expected a Commitment Ledger v1 object with a commitments array.")];
  }
  const findings = [];
  const snapshots = legacySnapshots(list, findings);
  const evidence = sources || notes.length ? { sources, notes: notes.map(originalNote) } : null;
  const origins = new Set();
  const ids = new Set();
  const clientNames = new Set(list.commitments.flatMap(row =>
    row?.intendedRecipient?.party === "client" && row.intendedRecipient.kind === "recipient"
      && hasText(row.intendedRecipient.name) ? [norm(row.intendedRecipient.name)] : []));
  for (const [index, row] of list.commitments.entries()) {
    const id = hasText(row?.id) ? row.id : "row[" + index + "]";
    const add = (field, reason, warning) => findings.push(diagnostic(id, field, reason, warning));
    if (!isRecord(row)) {
      add("row", "Expected a commitment object.");
      continue;
    }
    if (!hasText(row.id) || ids.has(row.id)) add("id", "Expected a unique commitment ID.");
    ids.add(row.id);
    if (!hasText(row.owner)) add("owner", "Expected an owner or Unassigned.");
    if (!hasText(row.title)) add("title", "Expected the promised action.");
    if (!(row.party === null || parties.includes(row.party))) add("party", "Expected a known party or null.");
    if (!isRecord(row.madeBy) || !["person", "agent", "unknown"].includes(row.madeBy.kind)
        || !optionalText(row.madeBy.name)) add("madeBy", "Expected person, agent or unknown with an optional name.");
    if (!statuses.includes(row.status)) add("status", "Expected Open, Completed, Unresolved or Cancelled.");
    if (row.questions !== undefined && (!Array.isArray(row.questions) || !row.questions.every(value => hasText(value)))) {
      add("questions", "Expected an array of questions.");
    }

    const original = legacyOrigin(row, snapshots, origins, add);
    const history = checkHistory(row, sources, add);
    const canCheckRecipient = checkRecipient(row, history, add);
    if (hasText(row.title) && hasText(row.owner)) {
      checkDue(row, history, original, evidence, add);
      const deliveryOn = checkCompletion(row, history, canCheckRecipient, clientNames, evidence, list.commitments, add);
      checkCancellation(row, history, evidence, add);
      checkConditions(row, history, deliveryOn, add);
    }
  }
  return findings;
}

function checkNoteEvidence(list, sources, notes) {
  const findings = [];
  const appearsInNotes = text => notes.some(note => note.includes(text));
  const quote = value => JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029]/gu,
    char => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));
  const missingSources = new Map();
  for (const [id, source] of sources ?? []) {
    if (!appearsInNotes(source.text)) missingSources.set(id, new Set());
  }
  const rows = Array.isArray(list?.commitments) ? list.commitments : [];
  for (const [rowIndex, row] of rows.entries()) {
    const id = hasText(row?.id) ? row.id : "row[" + rowIndex + "]";
    if (!Array.isArray(row?.history)) continue;
    for (const [entryIndex, entry] of row.history.entries()) {
      missingSources.get(entry?.sourceId)?.add(id);
      if (hasText(entry?.quote) && !appearsInNotes(entry.quote)) {
        findings.push(diagnostic(id, "history[" + entryIndex + "].quote",
          "Exact quote missing from all note files: " + quote(entry.quote)));
      }
    }
  }
  for (const [id, rowIds] of missingSources) {
    for (const rowId of rowIds.size ? rowIds : ["sources"]) {
      findings.push(diagnostic(rowId, "source " + quote(id) + " text",
        "Exact source text missing from all note files: " + quote(sources.get(id).text)));
    }
  }
  return findings;
}

function importedId(sha256, index) {
  return "desk-" + sha256 + "-" + index;
}

function legacyHistory(entry, rowId, index) {
  const parts = entry.label.split(/\s*(?:·|\|)\s*/);
  const dates = calendarWords(parts[0]);
  return {
    ...entry,
    id: rowId + "-history-" + index,
    sourceId: rowId + "-source-" + index,
    sourceDate: dates.length === 1 && validDate(dates[0]) ? dates[0] : null,
    speaker: parts.length === 2 && hasText(parts[1]) ? parts[1] : null,
  };
}

function legacyTarget(row, history) {
  const candidates = new Map();
  const actions = new RegExp("^(.*?)(?:['’]ll| will| shall| (?:has )?agreed to| agrees to| (?:has )?promised to|"
    + " promises to| committed to) (?:" + deliveryActions + ") (.+?) to (.+)$", "i");
  for (const entry of history) {
    const claim = actions.exec(stripStop(entry.quote));
    if (!claim || !hasText(entry.speaker)) continue;
    const [, actor, item, rest] = claim;
    if (!ownerActor(actor, row.owner, entry.speaker)) continue;
    const destination = destinationAndTime(
      beforeCondition(rest.split(/\s+for review\b/i)[0]),
    ).name;
    if (!hasText(destination) || /^(?:the )?(?:client|customer|them|you|us)$/i.test(destination)) continue;
    const expected = norm(stripStop(row.title)).replace(/^\S+\s+/, "");
    if (expected !== norm(item) && expected !== norm(item + " to " + destination)) continue;
    const target = { kind: "recipient", name: destination, party: null,
      basis: "source", evidenceId: entry.id };
    if (targetEvidence(entry, { ...row, intendedRecipient: target })) candidates.set(norm(destination), target);
  }
  return candidates.size === 1 ? candidates.values().next().value :
    { kind: "unknown", name: null, party: null, basis: null, evidenceId: null };
}

function importedRow(original, sha256, index) {
  const id = importedId(sha256, index);
  const history = original.history.map((entry, position) => legacyHistory(entry, id, position));
  const dates = currentDueDates(dueClaims(history, { title: original.title }));
  const dueEvidence = dates.size === 1 && dates.has(original.due) ? history.reduce((latest, entry) => {
    const candidates = dateClaim(entry, original.title);
    return candidates.length === 1 && candidates[0] === original.due ? entry : latest;
  }, null) : null;
  const intendedRecipient = legacyTarget(original, history);
  const conditions = history.flatMap(entry =>
    promiseConditions(entry, { ...original, intendedRecipient }).map(text =>
      ({ text, evidenceId: entry.id, metEvidenceId: null })));
  const row = {
    ...original,
    id,
    owner: original.owner,
    title: original.title,
    party: null,
    madeBy: { kind: "unknown", name: null },
    intendedRecipient,
    due: original.due,
    dueEvidenceId: dueEvidence?.id ?? null,
    status: original.status,
    conditions,
    completion: null,
    history,
    questions: [],
    deskSourceHash: sha256,
    deskRowIndex: index,
  };

  if (original.status === "Completed" && ((row.due === null && dates.size > 1) || !retainLegacyClosure(row))) {
    row.status = "Open";
    row.questions.push("What reached the agreed recipient, on what date, and who confirmed it? Supply the exact quote.");
  }
  if (dates.size > 1) {
    row.questions.push("Which date was agreed? The original Desk notes disagree.");
    if (row.due === null && original.status !== "Completed") row.status = "Unresolved";
  }
  return row;
}

function retainLegacyClosure(row) {
  if (row.intendedRecipient.kind !== "recipient") return false;
  const history = new Map(row.history.map(entry => [entry.id, entry]));
  const clientNames = new Set();
  for (const entry of row.history.toReversed()) {
    if (!hasText(entry.speaker)) continue;
    const completion = { confirmedBy: entry.speaker, evidenceId: entry.id,
      proofType: "delivery", recipient: row.intendedRecipient.name };
    const deliveryOn = qualifyingDelivery(row, completion, entry, clientNames);
    if (!deliveryOn || laterRetraction(row, history, entry, clientNames)) continue;
    const proofs = row.conditions.map(condition =>
      row.history.find(proof => conditionProof(condition, proof, row, deliveryOn)));
    if (proofs.some(proof => !proof)) continue;
    row.completion = completion;
    row.conditions.forEach((condition, index) => { condition.metEvidenceId = proofs[index].id; });
    return true;
  }
  return false;
}

function sharesPromise(row, prior) {
  return row.history.some(entry => /\b(?:will|shall|agreed to|promised to)\b|['’]ll\b/i.test(entry.quote)
    && (entry.sourceDate || entry.speaker)
    && prior.history.some(previous => previous.sourceId === entry.sourceId
      || (previous.label === entry.label && previous.quote === entry.quote)));
}

function importDesk(text, existingText) {
  const desk = legacyList(text);
  const sha256 = digest(text);
  const existing = existingText === undefined ? null : parseLedgerJson(existingText);
  if (existingText !== undefined) {
    const findings = checkList(existing);
    if (findings.some(item => !item.warning)) return { findings };
    if (existing.deskSources?.some(source => source.sha256 === sha256)) {
      return { text: existingText, findings: [] };
    }
  }

  const commitments = desk.commitments.map((row, index) => importedRow(row, sha256, index));
  const current = existing?.commitments ?? [];
  const overlap = commitments.find(row =>
    current.some(prior => norm(prior.title) === norm(row.title) || sharesPromise(row, prior)));
  if (overlap) {
    return { findings: [diagnostic(overlap.id, "deskSourceHash",
      "Which existing commitment matches this Desk row? Matching text alone is ambiguous.")] };
  }
  const list = {
    ...existing,
    format: "commitment-ledger",
    version: 1,
    commitments: [...current, ...commitments],
    deskSources: [...(existing?.deskSources ?? []), { sha256, text }],
  };
  const findings = checkList(list);
  if (findings.some(item => !item.warning)) return { findings };
  return { text: stringifyLedgerJson(list), findings: [...findings, ...commitments.flatMap(row =>
    row.questions.map(question => diagnostic(row.id, "completion", question, true)))] };
}

function readText(filename) {
  let bytes;
  try {
    bytes = readFileSync(filename);
  } catch {
    throw new InputError("Could not read the named file.", 2);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new InputError("Expected UTF-8 file content.");
  }
}

const validPath = value => hasText(value) && !value.startsWith("--");

function validationOptions(args) {
  let sources;
  const notes = [];
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "--sources" && sources === undefined && validPath(args[index + 1])) {
      sources = args[++index];
    } else if (args[index] === "--notes" && !notes.length && validPath(args[index + 1])) {
      while (validPath(args[index + 1])) notes.push(args[++index]);
    } else {
      return null;
    }
  }
  return { sources, notes };
}

function readNote(filename) {
  try {
    return readText(filename);
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    throw new InputError("Note file " + JSON.stringify(filename) + ": " + error.message, 2);
  }
}

function main(args) {
  const [first, second, third, fourth] = args;
  try {
    if (first === "--import-desk" && validPath(second)
        && (args.length === 2 || (args.length === 4 && third === "--existing" && validPath(fourth)))) {
      const { text, findings } = importDesk(readText(second), fourth === undefined ? undefined : readText(fourth));
      report(findings);
      if (text === undefined) return 1;
      process.stdout.write(text);
      return 0;
    }
    const options = validPath(first) ? validationOptions(args.slice(1)) : null;
    if (options) {
      const notes = options.notes.map(readNote);
      const list = parseLedgerJson(readText(first));
      const sources = options.sources === undefined ? undefined
        : readSourceList(parseLedgerJson(readText(options.sources)));
      const findings = checkList(list, sources, notes).concat(notes.length ? checkNoteEvidence(list, sources, notes) : []);
      report(findings);
      return findings.some(item => !item.warning) ? 1 : 0;
    }
    throw new InputError("Usage: check-list.mjs list.json [--sources notes.json] "
      + "[--notes note1.txt [note2.md ...]] or "
      + "check-list.mjs --import-desk desk.json [--existing list.json].", 2);
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    process.stderr.write("list input: " + error.message + "\n");
    return error.code;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
