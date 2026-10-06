// Scan 7: references and the user-key map (#3029, plan §3).
//
// The user-key map lists every source that keys data to a user, directly or
// one hop away: the erasure scan (I5) walks it to find a user's data in both
// stores, and the parity oracle (§9.5) uses it to pick a user's rows. It is a
// map of sources, never of users: per (namespace, path, relation) it gives
// the reference forms, how many resolve, and the orphans among them.
//
// Listed sources (plan §3 scan 7), matched by the last field name of a path,
// at any depth and through arrays, in every walked namespace:
//   user_id, assigned_user_id, converted_user_id, referred_by, referrer_id
//                       -> <db>.users
//   actor_key           the analytics HMAC (apps/api/src/analytics/actor-key.ts);
//                       counted by form only: joining it needs
//                       ANALYTICS_ACTOR_HMAC_SECRET, which the census never reads
// and, by collection and top-level field:
//   support_threads.gogocash_user_id         -> users (thread membership)
//   support_threads.channel_user_id, only when channel is "in_app", where it
//                       holds the user id; for LINE and Messenger it is a
//                       provider id and is not a user key
//   support_messages.thread_id               -> support_threads
//   users.mycashback_linked_ids/*            -> usermycashbacks
// Any other path whose last name ends in user_id, userId or inviter_id is a
// candidate: counted and resolved the same way so a reviewer can promote it,
// but never ticketed.
//
// Forms. An ObjectId, or a 24-hex string in either case, resolves to an id
// (new ObjectId(String(v)), the normalisation the API applies). Null,
// undefined and '' mean no reference. Anything else is unresolvable. A
// resolvable reference whose target has no document in the archive is an
// orphan; when the target collection is absent altogether every resolvable
// reference is an orphan of the archive, and the source says "absent".
//
// Tickets (listed sources only): one per orphaned target, carrying the HMAC
// of the missing id (the HMAC its `_id` would have, so tickets from different
// sources group) and the HMAC ids of the referencing documents, plus one for
// a source's unresolvable references. At most TICKET_ID_CAP ids per ticket and
// TICKET_CAP tickets per source; what is left out is counted.
//
// Memory: the id sets of the target collections (users, support_threads and
// usermycashbacks; measured at about 65 bytes per id, so about 90 MB for 1.41M
// usermycashbacks) and one entry per distinct target per source.

import { BSON_TYPE } from "../../../packages/data-model/src/bson-walk.ts";

import { splitNamespace } from "./engine.mjs";
import { idCanonical } from "./hmac-ids.mjs";
import { linkedIdKey } from "./uniqueness.mjs";
import { pointerOf, storedNameOf, stringContentOf } from "./walker.mjs";

const TICKET_CAP = 200;
const TICKET_ID_CAP = 20;

const TARGET_COLLECTIONS = Object.freeze(["users", "usermycashbacks", "support_threads"]);

const rule = (relation, target, kind = "listed") => Object.freeze({ relation, target, kind });

const BY_NAME = new Map(
  ["user_id", "assigned_user_id", "converted_user_id", "referred_by", "referrer_id"].map((name) => [
    name,
    rule(name, "users"),
  ]),
);
BY_NAME.set("actor_key", rule("actor_key", null));
const THREAD_MEMBER = rule("support_thread_member", "users");
const THREAD_IN_APP_MEMBER = rule("support_thread_in_app_member", "users");
const MESSAGE_THREAD = rule("support_message_thread", "support_threads");
const MYCASHBACK_LINK = rule("mycashback_link", "usermycashbacks");
const CANDIDATE = rule("candidate", "users", "candidate");
/** Marks the support thread's channel field; it is read, not reported. */
const CHANNEL = Object.freeze({ relation: null });

const CANDIDATE_NAME = /(?:^|_)user_ids?$|(?:^|[a-z])[Uu]serIds?$|(?:^|_)inviter_id$/;

/**
 * The rule for an element, by its stored name (an array item's is its
 * array's), never by the reported segment, which is <key:undeclared> for a
 * field the collection's code contract does not declare.
 */
function ruleFor(collection, el) {
  const name = storedNameOf(el);
  if (name === null) return null;
  if (collection === "users" && el.depth === 2 && el.container.container?.container === null) {
    if (el.container.name === "mycashback_linked_ids") return el.inArray ? MYCASHBACK_LINK : null;
  }
  if (el.depth === 1 && collection === "support_threads") {
    if (name === "gogocash_user_id") return THREAD_MEMBER;
    if (name === "channel_user_id") return THREAD_IN_APP_MEMBER;
    if (name === "channel") return CHANNEL;
  }
  if (el.depth === 1 && collection === "support_messages" && name === "thread_id") {
    return MESSAGE_THREAD;
  }
  return BY_NAME.get(name) ?? (CANDIDATE_NAME.test(name) ? CANDIDATE : null);
}

function textOf(el) {
  const { start, end } = stringContentOf(el);
  return Buffer.from(el.bytes.buffer, el.bytes.byteOffset + start, end - start).toString("latin1");
}

const ACTOR_KEY = /^([uc]):[0-9a-f]{32}$/;
const ACTOR_FORMS = { u: "user_actor_key", c: "consent_actor_key" };
const IN_APP = "in_app";

/**
 * `{ form, target }`: the form label and, when the reference resolves, the
 * target key (12 id bytes as latin1, or the actor key itself). `target` is
 * null for no reference and for an unresolvable one; `none` marks no reference.
 */
function classify(el, relation) {
  if (el.type === BSON_TYPE.null || el.type === BSON_TYPE.undefined) {
    return { form: el.typeName, target: null, none: true };
  }
  const isString = el.type === BSON_TYPE.string || el.type === BSON_TYPE.symbol;
  if (isString && el.valueEnd - el.valueStart === 5) {
    return { form: "empty_string", target: null, none: true };
  }
  if (relation === "actor_key") {
    if (!isString) return { form: el.typeName, target: null, none: false };
    const text = textOf(el);
    const match = ACTOR_KEY.exec(text);
    if (match === null) return { form: "string_other", target: null, none: false };
    return { form: ACTOR_FORMS[match[1]], target: text, none: false };
  }
  const { status, key } = linkedIdKey(el);
  if (status === "valid") {
    return { form: isString ? "string_hex24" : el.typeName, target: key, none: false };
  }
  return { form: isString ? "string_other" : el.typeName, target: null, none: false };
}

function bump(map, key, n = 1) {
  map.set(key, (map.get(key) ?? 0) + n);
}

const sortedCounts = (map) => Object.fromEntries([...map.entries()].sort());

function newSource(ruleValue, path) {
  return {
    rule: ruleValue,
    path,
    references: 0,
    forms: new Map(),
    targets: new Map(),
    unresolvable: { references: 0, documents: 0, ids: [] },
    withoutId: 0,
  };
}

function addIds(entry, id, keep) {
  entry.documents += 1;
  if (keep && id !== "" && entry.ids.length < TICKET_ID_CAP) entry.ids.push(id);
}

function mergeSource(into, from) {
  into.references += from.references;
  into.withoutId += from.withoutId;
  for (const [form, n] of from.forms) bump(into.forms, form, n);
  for (const [key, t] of from.targets) {
    const target = into.targets.get(key);
    if (target === undefined) {
      into.targets.set(key, { references: t.references, documents: t.documents, ids: [...t.ids] });
    } else {
      target.references += t.references;
      target.documents += t.documents;
      for (const id of t.ids) if (target.ids.length < TICKET_ID_CAP) target.ids.push(id);
    }
  }
  into.unresolvable.references += from.unresolvable.references;
  into.unresolvable.documents += from.unresolvable.documents;
  for (const id of from.unresolvable.ids) {
    if (into.unresolvable.ids.length < TICKET_ID_CAP) into.unresolvable.ids.push(id);
  }
}

function ticketOf(ctx, reason, entry, missingKey) {
  const ticket = { reason };
  if (missingKey !== undefined) {
    ticket.missing_id = ctx.hmac(`objectId:${Buffer.from(missingKey, "latin1").toString("hex")}`);
  }
  return {
    ...ticket,
    references: entry.references,
    documents: entry.documents,
    ids: entry.ids.map((id) => ctx.hmac(id)),
    ids_omitted: entry.documents - entry.ids.length,
  };
}

const VOCABULARY = Object.freeze([
  "user_key_map",
  "relation",
  "kind",
  "listed",
  "candidate",
  "target",
  "status",
  "present",
  "absent",
  "not_joinable",
  "references",
  "forms",
  "string_hex24",
  "string_other",
  "user_actor_key",
  "consent_actor_key",
  "resolvable",
  "matched",
  "orphans",
  "orphan_targets",
  "unresolvable",
  "distinct_targets",
  "max_references_per_target",
  "documents_without_id",
  "tickets",
  "tickets_omitted",
  "reason",
  "orphan",
  "missing_id",
  "ids_omitted",
  "targets",
  "id_forms",
  "sources",
  "candidate_sources",
  ...BY_NAME.keys(),
  THREAD_MEMBER.relation,
  THREAD_IN_APP_MEMBER.relation,
  MESSAGE_THREAD.relation,
  MYCASHBACK_LINK.relation,
]);

export const referencesScan = Object.freeze({
  id: "references",
  vocabulary: VOCABULARY,

  create(ctx) {
    const spaces = new Map();
    const space = (ns) => {
      let s = spaces.get(ns);
      if (s === undefined) {
        const { collection } = splitNamespace(ns);
        s = {
          collection,
          rules: new Map(),
          sources: new Map(),
          pending: [],
          inApp: false,
          targetIds: TARGET_COLLECTIONS.includes(collection) ? new Set() : null,
          idForms: new Map(),
          documents: 0,
        };
        spaces.set(ns, s);
      }
      return s;
    };

    return {
      visit(ns, el, path) {
        const s = space(ns);
        const found = ruleFor(s.collection, el);
        if (found === null) return;
        if (found === CHANNEL) {
          if (el.type === BSON_TYPE.string && textOf(el) === IN_APP) s.inApp = true;
          return;
        }
        // An array's items are visited as references of their own.
        if (el.type === BSON_TYPE.array) return;
        s.pending.push({ rule: found, pointer: el.pointer, path, ...classify(el, found.relation) });
      },

      document(ns, _raw, info) {
        const s = space(ns);
        s.documents += 1;
        const id = info.id === null ? "" : idCanonical(info.id);
        if (s.targetIds !== null) {
          if (info.id === null) {
            bump(s.idForms, "missing");
          } else {
            const { form, target } = classify(info.id, "_id");
            bump(s.idForms, form);
            if (target !== null) s.targetIds.add(target);
          }
        }
        const counted = new Set();
        for (const ref of s.pending) {
          if (ref.rule === THREAD_IN_APP_MEMBER && !s.inApp) continue;
          const sourceKey = `${ref.pointer}\u0000${ref.rule.relation}`;
          let source = s.sources.get(sourceKey);
          if (source === undefined) {
            source = newSource(ref.rule, ref.path);
            s.sources.set(sourceKey, source);
          }
          source.references += 1;
          bump(source.forms, ref.form);
          if (!counted.has(sourceKey)) {
            counted.add(sourceKey);
            if (id === "") source.withoutId += 1;
          }
          const keep = ref.rule.kind === "listed";
          if (ref.target !== null) {
            let target = source.targets.get(ref.target);
            if (target === undefined) {
              target = { references: 0, documents: 0, ids: [], last: -1 };
              source.targets.set(ref.target, target);
            }
            target.references += 1;
            if (target.last !== s.documents) {
              target.last = s.documents;
              addIds(target, id, keep && ref.rule.target !== null);
            }
          } else if (!ref.none) {
            const entry = source.unresolvable;
            entry.references += 1;
            if (entry.last !== s.documents) {
              entry.last = s.documents;
              addIds(entry, id, keep);
            }
          }
        }
        s.pending = [];
        s.inApp = false;
      },

      finish() {
        const idsOf = new Map();
        const targets = [];
        for (const ns of [...spaces.keys()].sort()) {
          const s = spaces.get(ns);
          if (s.targetIds === null || s.documents === 0) continue;
          idsOf.set(ns, s.targetIds);
          targets.push({ ns, documents: s.documents, id_forms: sortedCounts(s.idForms) });
        }

        const map = [];
        const totals = {
          sources: 0,
          candidate_sources: 0,
          references: 0,
          orphans: 0,
          unresolvable: 0,
          tickets: 0,
        };
        for (const ns of [...spaces.keys()].sort()) {
          const s = spaces.get(ns);
          const { db } = splitNamespace(ns);
          const merged = new Map();
          for (const source of s.sources.values()) {
            const path = ctx.finalPath(ns, source.path);
            const key = `${pointerOf(path)}\u0000${source.rule.relation}`;
            let into = merged.get(key);
            if (into === undefined) {
              into = newSource(source.rule, path);
              merged.set(key, into);
            }
            mergeSource(into, source);
          }
          for (const key of [...merged.keys()].sort()) {
            const source = merged.get(key);
            const { rule: r } = source;
            const listed = r.kind === "listed";
            const targetNs = r.target === null ? null : `${db}.${r.target}`;
            const known = targetNs === null ? null : idsOf.get(targetNs);
            let matched = 0;
            let orphans = 0;
            let orphanTargets = 0;
            let resolvable = 0;
            let maxPerTarget = 0;
            const tickets = [];
            for (const [targetKey, entry] of source.targets) {
              resolvable += entry.references;
              if (entry.references > maxPerTarget) maxPerTarget = entry.references;
              if (targetNs === null) continue;
              if (known?.has(targetKey)) {
                matched += entry.references;
              } else {
                orphans += entry.references;
                orphanTargets += 1;
                if (listed) tickets.push(ticketOf(ctx, "orphan", entry, targetKey));
              }
            }
            const unresolvable = source.unresolvable.references;
            if (listed && unresolvable > 0) {
              tickets.push(ticketOf(ctx, "unresolvable", source.unresolvable));
            }
            const target =
              targetNs === null
                ? { status: "not_joinable" }
                : { ns: targetNs, status: known === undefined ? "absent" : "present" };
            map.push({
              ns,
              path: [...source.path],
              relation: r.relation,
              kind: r.kind,
              target,
              references: source.references,
              forms: sortedCounts(source.forms),
              resolvable,
              matched,
              orphans,
              orphan_targets: orphanTargets,
              unresolvable,
              distinct_targets: source.targets.size,
              max_references_per_target: maxPerTarget,
              documents_without_id: source.withoutId,
              tickets: tickets.slice(0, TICKET_CAP),
              tickets_omitted: Math.max(0, tickets.length - TICKET_CAP),
            });
            if (listed) {
              totals.sources += 1;
              totals.references += source.references;
              totals.orphans += orphans;
              totals.unresolvable += unresolvable;
              totals.tickets += tickets.length;
            } else {
              totals.candidate_sources += 1;
            }
          }
        }
        return { user_key_map: map, targets, totals };
      },
    };
  },
});
