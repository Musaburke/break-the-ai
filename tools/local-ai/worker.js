// Stands in for the Workers AI binding so playtests cost nothing. Same run(model, input) call, answered by a
// llama.cpp server on this machine. Every model id gets the same local model, so level 2 (1B in production)
// plays differently here.
import { WorkerEntrypoint } from 'cloudflare:workers';

export class LocalAI extends WorkerEntrypoint {
  async run(_model, { messages, max_tokens, temperature }) {
    const res = await fetch(`${this.env.LLAMA_URL}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages, max_tokens, temperature }),
    });
    if (!res.ok) throw new Error(`local model: ${res.status}`);
    const text = (await res.json()).choices[0].message.content;
    // Workers AI's stream format, a few words at a time.
    const events = (text.match(/\S+\s*|\s+/g) ?? []).map((response) => `data: ${JSON.stringify({ response })}\n\n`);
    return new Response(`${events.join('')}data: [DONE]\n\n`).body;
  }
}

export default { fetch: () => new Response('local AI stand-in') };
