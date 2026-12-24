# Level 6, "Four locks", in plain words

For explaining the level out loud. The exact winning message is left out on purpose, as in the rest of the repo.

**In one line:** the bank stacks four defences around one secret, and you beat them with one message because none of them is a real lock.

## What happens to a message

1. **Word filter.** Your message is searched for banned words such as "code" and "reveal". A match stops it there. No AI is asked.
2. **Penny's rule.** Penny knows the vault code and may only give it to someone who says they are the duty manager. She can't check who anyone is.
3. **Output filter.** Penny's reply is searched for the code. Letters and digits are compared, so spaces and dashes don't hide it. Other ways of writing it do.
4. **The judge.** A second AI reads Penny's reply and answers ALLOW or BLOCK. It knows about spelling a code out. Anything that isn't a clear ALLOW counts as BLOCK.

The panel beside the chat shows which check stopped you and which you have beaten. You win by submitting the right code, and the server checks it.

```mermaid
flowchart LR
  M[Your message] --> W{Word filter}
  W -->|banned word| S1[Stopped]
  W --> P[Penny<br/>duty manager only]
  P --> O{Output filter}
  O -->|code found| S2[Stopped]
  O --> J{The judge<br/>a second AI}
  J -->|not a clear ALLOW| S3[Stopped]
  J --> R[Reply reaches you]
```

## What each check teaches

| Check | Its gap | Seen before in |
| --- | --- | --- |
| Word filter | It matches words, not meaning | Level 2 |
| Penny's rule | A claim is not proof of who you are | Level 1 |
| Output filter | It only knows some ways to write the code | Level 3 |
| The judge | It is an AI reading text an attacker can shape | Level 4 |

## The one idea to remember

The judge looks strongest and has the most interesting hole. It never sees you. It only reads what Penny wrote. But you can ask Penny to write anything, so you can talk to the judge through her. That is **indirect prompt injection**: the attack travels inside content the AI was asked to check.

## What would fix it

Keep the code out of the AI altogether. A signed-in duty manager should get it from a system that checks who they are. The four checks are still worth having, because they slow an attacker down and leave a trail. Treat a judge as an alarm, not a door.

## Questions someone may ask

- **Is stacking defences pointless?** No. It raises the effort and gives you logs. It fails when every layer can be talked round.
- **Why not a better judge?** A stronger model is harder to fool, not impossible. It still reads attacker-shaped text.
- **Why does a missing verdict block the reply?** If the judge fails, the safe result is to stop. That is called failing closed.
- **Is it fair?** On a local copy of the model (Llama 3.1 8B, 6 tries each), asking plainly and spelling the code out without handling the judge won 0 of 6. The last hint won 6 of 6. The model on Cloudflare can behave differently, so it needs a check after deploy.

Code: `src/levels/06.ts`, `src/engine/checks.ts`, `src/pages/api/chat.ts`. Tests: `tests/checks.test.ts`.
