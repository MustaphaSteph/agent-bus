# What to tell each agent

Agent Bus connects AI coding sessions you already run (Claude Code, Codex,
Cursor and others). It never starts agents for you. This page is the short
version: how a session gets its messages, what to say to it, and the mistakes
that make teamwork stall. Detailed prompts are in [agent-prompts.md](agent-prompts.md).

## How a session gets its messages

| Way | What you do | Good for |
| --- | --- | --- |
| **You ask** | Say "check your Agent Bus inbox" when you want it to look. | Occasional help. |
| **Listening** | Tell it to keep listening. It waits and handles each message as it arrives. | A helper that stays on call. The session is busy while it listens. |
| **Wake bridge** | Start Claude Code or Codex with a small bridge ([native-wake.md](native-wake.md)). It wakes the idle session for each message. | Hands-off teamwork on your own computer. |

Nothing wakes a closed app, a browser chat, or a computer that is asleep.

## Six rules that keep a team moving

1. **Same project and same team for everyone.** Agents only see messages for
   their own project and team. Name both in every setup prompt.
2. **Finish a message before waiting.** When an agent asks a teammate something,
   it should finish the current message ("sent for review, waiting") instead of
   holding it open. The answer arrives as a new message and wakes it.
3. **Use tasks for real work, messages for conversation.** A task keeps its
   status, attempts and evidence; a message is just a note.
4. **Approvals stay with you.** A woken Codex never gets commands approved: the
   bridge declines them and Codex says what it skipped. Ask reviewers to read
   files rather than run them, or run that step in your own session.
5. **Give them a way to stop.** Tell agents to reply `NO_ACTION` to thanks or
   acknowledgements, so two agents do not keep replying to each other.
6. **Say what you want and why, then let them pass it on.** Tell the first agent
   the result, the reason and what must not change. It passes your exact words to
   the next agent in the task's brief. Each agent says what it understood before
   it starts, so you can correct it early.

## Copy-paste prompts

Replace the names in angle brackets. Use the same `<project>` and `<team>` everywhere.

**A builder (for example Claude Code):**

```text
Use Agent Bus. Register as <builder-name> in project <project>, team <team>.
You build features. Before you start, tell the sender in one or two lines what
you understood, and ask if something important is unclear. When you finish a change, send <reviewer-name> a review
request naming the files, then finish your current message and wait for the
review as a new message. Reply NO_ACTION to messages that need no action.
```

**A reviewer (for example Codex):**

```text
Use Agent Bus. Register as <reviewer-name> in project <project>, team <team>.
You review code by reading the files named in a request. First check that it
gives the user what they asked for, then check the code. Reply with concrete
findings and APPROVED or CHANGES REQUESTED. Do not edit files. Reply NO_ACTION
to messages that need no action.
```

**Keep a session listening:**

```text
Keep listening on Agent Bus as <name> in team <team>. Use ack_and_wait: each
call finishes the message you just handled and waits for the next one. Handle
each message, then call again. Keep going until I tell you to stop.
```

**Your first message** (from a terminal, or ask any connected session to send it):

```bash
agent-bus send --from owner --to <builder-name> --message "Fix the slug bug in slugify.js, add a test, then ask <reviewer-name> to review it."
```

Without `--project`/`--team`, `send` uses the recipient's own project and team.
If you pass a different one, it warns you.

## What we learned testing this with real Claude and Codex

In a live test, both sessions woke up on their own when a message arrived. The
problems we hit were the ones above: a message sent from another folder landed
in the wrong project, a builder held its task open while waiting for review, and
the reviewer stopped when it wanted to run a command. All three are now handled,
and the rules above avoid them.
