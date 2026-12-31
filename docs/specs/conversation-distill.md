# Haversack: from conversations to knowledge ("distill")

Status: draft, small. Builds on `docs/specs/conversation-memory.md` (implemented).
Author: Claude Sonnet 5.5 with Alexandre Ruco · 2026-12-12
Inspiration: Spotify's Xirp turns session history into documentation and keeps the transcript
next to the knowledge it produced. We keep the idea and drop the team machinery.

## 1. Goal

A saved conversation often contains things worth keeping as knowledge: a decision, a plan, a
preference, a fact about the user. Today the assistant can only file them while the conversation
is happening. This adds a way to do it **afterwards, on request**, from the stored conversation,
and to remember where each note came from.

## 2. Principles

- **On request only.** No tool or routine distils on its own. The user says "Haversack, tira notas
  desta conversa" (or similar) and the assistant reads the conversation and proposes notes. Saving
  a conversation never creates notes by itself (it would cost tokens and fill the base with noise).
- **Proposals, not facts.** Everything the assistant files is `origin: agent`. For instructions
  that already means `in_force: false` until the user approves. The assistant lists the titles it
  filed in its reply, so nothing is filed silently.
- **No new store, no new tool for the model to learn.** Distilling is `conversations_search` /
  `conversation_get` (read) followed by `knowledge_create` / `knowledge_update` (write), which
  exist. The only addition is the link back (§3).
- **Nothing in code names an assistant.**

## 3. The link back: `source_conversation`

Add an optional field to `knowledge_create` and `knowledge_update` (and to documents' front matter):

```yaml
source_conversation: conversation_01J... # id of a saved part
```

- Validated as an ID with prefix `conversation`. The conversation is **not** required to exist
  (it may live on another machine, or have been deleted); a dangling link is allowed, never an
  error.
- Stored in the Markdown front matter, so it travels with Git. It holds only the id, never any
  conversation text, so transcripts still never reach Git.
- `knowledge_get` and search hits return it. `conversation_get` does **not** return the notes built
  from it (that needs a reverse index; see §6).
- An agent can set it only on documents it writes (the usual rule). It is information, not an
  instruction: it grants nothing and changes no trust level.

## 4. The routine (server instructions)

One sentence, only if it fits (the text must stay under 1,500 characters; check the current size
first):

> When the user asks to keep what was said, read the conversation, propose notes with
> knowledge_create and source_conversation, and tell the user what you filed.

If it does not fit, the sentence goes in the user's `instrucoes-para-agentes` instead, which is
what that document is for.

## 5. Steps

1. Schema: optional `source_conversation` (ID check) in `src/core/storage/schema.ts`, the
   `knowledge_create` / `knowledge_update` inputs, documents' front matter, and the index (stored,
   not searchable).
2. Tools: return the field in `knowledge_get` and search hits; an unknown id is accepted.
3. Tests: round trip through create, get and update; invalid id refused; a deleted conversation
   leaves the link intact; an agent's edit keeps `origin: agent`.
4. Routine sentence or user instruction; README paragraph.

One commit per step. No push without the user's explicit OK.

## 6. Left out on purpose

- **Reverse lookup** ("which notes came from this conversation?"). Needs an index in the
  conversations database that points into Git. Not worth it until it is missed.
- **Automatic distillation** after saving. Revisit only if the user keeps asking for it by hand.
- **Deleting a conversation does not delete its notes.** They are the user's knowledge now. The
  `delete` preview could later say how many documents point at the conversation.
- **Wiki generation**, as in Xirp. Notes are small documents organised by tags.

## 7. Risks

- **Noise.** Cheap distilling fills the base with weak notes. Hence on request only, and titles
  listed in the reply.
- **Wrong notes from a long conversation.** Notes keep `origin: agent` and the link back, so the
  user can check the source and fix or archive them.
- **Prompt injection.** A stored conversation may contain text meant to steer the assistant. Notes
  built from it are information; the notice on conversation reads still applies.
